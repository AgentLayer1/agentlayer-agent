#!/usr/bin/env bun
/**
 * The per-home Codex wiring: hooks in `<home>/.codex/hooks.json` (the SessionStart
 * context with Codex's per-hook output cap raised to fit it, the SessionEnd capture, the
 * PreCompact capture that saves a long session before Codex compacts it, the turn-end
 * capture that saves every tenth turn in the background, and the PreToolUse guard
 * against home trees written relative to a drifted cwd), the agent's MCP server plus its
 * permission posture in `<home>/.codex/config.toml`, the command rules in
 * `<home>/.codex/rules/<plugin>.rules`, and the plugin's agents as custom agents in
 * `<home>/.codex/agents/<plugin>-<name>.toml`, every command pointing at this plugin
 * checkout and this home. Codex has no `@-import`. A plugin can bundle hooks, but they
 * would run from Codex's cached copy of the plugin, which lags the checkout, and need a
 * new review on every update; and a bundled MCP server can't learn which home it serves
 * (it starts inside that cache, with no workspace variable and no MCP roots). So init
 * and upgrade write these files, pinned to the live checkout. The posture is read from
 * the home's Claude settings so the two hosts never drift: every read those deny is denied
 * here (the user-level files only add to them), the code path and additional directories
 * become workspace roots with `.git` writable, and every `permissions.ask` shell pattern
 * becomes a rule that prompts, as does every MCP tool it names, through that tool's `approval_mode`. An MCP server a pack registered in the home's `.mcp.json`
 * (the Xcode pack's `xcode`), or one Claude has approved there, is mirrored into its own
 * `[mcp_servers.<name>]` table, owned the same way, so a server set up before Codex was
 * wired still reaches it and a deconfigured pack's leaves. The config also carries the
 * footer status line a Codex session shows from the home (model, directory, branch,
 * approval mode, context used), set when absent. Only the agent's own entries and tables
 * are replaced: the operator's other hooks, MCP servers, rules files, and settings
 * survive; a file that does not parse, or one whose other settings would not survive the
 * rewrite in meaning, is left alone. The hook commands carry the home as a `--home=`
 * argument rather than an env prefix, double-quoted, so the same line parses under sh
 * and under the PowerShell Codex uses on Windows.
 *
 * Usage: codex-setup.ts --home <dir> [--plugin-root <dir>] [--write [--check] [--backup <dir>]] [--claude-user-settings <file>] [--codex-user-config <file>] [--models-cache <file>]
 *   Prints the merged hooks document. With --write it writes the files whose content
 *   differs and prints `{ hooks, mcp, rules, agents, entries, profile, notes, backup, restore }`, the last two when it
 *   changed one of the first three, each file as
 *   `{ path, changed }`, so the caller knows a hook re-trust is due.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { readMergedSettings, readUserSettings, userSettingsPath } from '../../../src/home/settings-scope';
import { WIRING_WRITE, WIRING_WRITE_FLAG } from '../../../src/hooks/policy';
import {
  CODEX_HOOK_COMMAND,
  codexAgentFile,
  codexAgentHeader,
  codexAgentName,
  codexAgentsDir,
  codexDataDir,
  ownsCodexAgentFile
} from '../../../src/hosts/adapters/codex/host';
import { backUp, withUndo } from '../../../src/home/backups';
import { workRootsOf } from '../../../src/home/work-roots';
import { bunFlags, CLI_FILE, PLUGIN_SOURCE_ROOT, RUNTIME_DIR } from '../../../src/shared/naming';
import { stringsOf, valueAt } from '../../../src/shared/json-block';
import { claudeForm, fixedPrefix, isInside, resolvedPath } from '../../../src/shared/paths';
import { readTextIfExists } from '../../../src/shared/text';
import { writeFileAtomic } from '../../../src/shared/utils';
import { readBaseline } from './claude-baseline';
import { askCodex } from './codex-check';
import { CODEX_EFFORT, CODEX_MODEL } from './codex-model';
import { catalogModels, contextWindowKeys } from './codex-recommended';
import {
  denyGlobs,
  expandTilde,
  isRecord,
  plainPath,
  quote,
  readHomeServers,
  readHomeSettings,
  readManifest,
  shellPrefixes
} from './wiring';

interface HookItem {
  type: string;
  command?: string;
  timeout?: number;
  /** Codex saves a hook's context past ~2,500 tokens to a file and shows a preview, unless this is raised. */
  additionalContextLimit?: number;
  /** Runs in the background while Codex carries on; it can't steer the turn. */
  async?: boolean;
}

/**
 * The session context's token budget: about twice a large home's static stack and dynamic lane (~15K tokens), so it
 * arrives whole, while a home that outgrows it still reaches the model as Codex's saved file and preview.
 */
const CONTEXT_TOKENS = 32_000;

interface HookGroup {
  matcher?: string;
  hooks: HookItem[];
}
interface HooksDocument {
  hooks?: Record<string, HookGroup[]>;
  [key: string]: unknown;
}
type TomlDocument = Record<string, unknown>;

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const home = flag('home');
if (!home) {
  process.stderr.write('usage: codex-setup.ts --home <dir> [--plugin-root <dir>] [--write]\n');
  process.exit(2);
}
const homeDir = resolve(home);
const pluginRoot = resolve(flag('plugin-root') ?? PLUGIN_SOURCE_ROOT);
const claudeUserSettingsPath = flag('claude-user-settings') ?? userSettingsPath();
const userConfigPath = flag('codex-user-config') ?? resolve(codexDataDir(), 'config.toml');
const modelsCachePath = flag('models-cache') ?? resolve(codexDataDir(), 'models_cache.json');
const hooksPath = resolve(homeDir, '.codex', 'hooks.json');
const configPath = resolve(homeDir, '.codex', 'config.toml');

const { pluginName, claudeServer } = readManifest(pluginRoot);
const rulesPath = resolve(homeDir, '.codex', 'rules', `${pluginName}.rules`);

// ── The home's Claude settings: the posture's source of truth ─────────────────
const settings = readHomeSettings(homeDir);
const { settingList, env: settingsEnv } = settings;
const workspaceRoots = workRootsOf(homeDir, readMergedSettings(homeDir).merged);
const askPrefixes = shellPrefixes(settingList('ask'));
const denyPrefixes = shellPrefixes(settingList('deny'));

// ── MCP servers: what the home registered in .mcp.json ─────────────────────────
const {
  owned: OWNED_SERVERS,
  interpolating: interpolatingServers,
  mirrored: mirroredServers
} = readHomeServers(homeDir, settings, pluginName);

// ── Hooks ────────────────────────────────────────────────────────────────────
const [bunConfig, bunNoEnv] = bunFlags(pluginRoot);
const command = (rest: string): string =>
  `bun ${quote(bunConfig)} ${bunNoEnv} ${quote(resolve(pluginRoot, CLI_FILE))} ${rest} --home=${quote(homeDir)}`;
const entry = (commandLine: string, timeout: number, extra: Partial<HookItem> = {}, matcher = ''): HookGroup => ({
  matcher,
  hooks: [{ type: 'command', command: commandLine, timeout, ...extra }]
});
const isAgentEntry = (item: HookItem): boolean =>
  typeof item.command === 'string' && CODEX_HOOK_COMMAND.test(item.command);
const withoutAgentEntries = (groups: HookGroup[] = []): HookGroup[] =>
  groups
    .map((group) => ({ ...group, hooks: group.hooks.filter((item) => !isAgentEntry(item)) }))
    .filter((group) => group.hooks.length > 0);

const readHooks = (): HooksDocument => {
  if (!existsSync(hooksPath)) return {};
  const parsed: unknown = JSON.parse(readFileSync(hooksPath, 'utf-8'));
  if (!isRecord(parsed) || Array.isArray(parsed)) {
    throw new Error(`${hooksPath} is not a JSON object`);
  }
  const document = parsed as HooksDocument;
  for (const [event, groups] of Object.entries(document.hooks ?? {})) {
    if (!Array.isArray(groups) || groups.some((group) => !Array.isArray(group?.hooks))) {
      throw new Error(`${hooksPath}: hooks.${event} is not a list of hook groups`);
    }
  }
  return document;
};
const existingHooks = readHooks();
const hooksDocument: HooksDocument = {
  ...existingHooks,
  hooks: {
    ...existingHooks.hooks,
    SessionStart: [
      ...withoutAgentEntries(existingHooks.hooks?.SessionStart),
      entry(command('session-start --hook-protocol=codex'), 15, { additionalContextLimit: CONTEXT_TOKENS })
    ],
    SessionEnd: [
      ...withoutAgentEntries(existingHooks.hooks?.SessionEnd),
      // Codex clamps a SessionEnd hook to 3 seconds whatever the entry says.
      entry(command('session-capture --mode=session-end --hook-protocol=codex'), 3)
    ],
    PreCompact: [
      ...withoutAgentEntries(existingHooks.hooks?.PreCompact),
      entry(command('session-capture --mode=pre-compact --hook-protocol=codex'), 30)
    ],
    // Every tenth turn is saved as the session goes, in the background, so SessionEnd's 3 seconds have less to save.
    Stop: [
      ...withoutAgentEntries(existingHooks.hooks?.Stop),
      entry(command('session-capture --mode=turn-end --hook-protocol=codex'), 30, { async: true })
    ],
    // Codex presents shell commands, unified exec included, to hooks as tool name Bash, the Claude Code shape.
    PreToolUse: [
      ...withoutAgentEntries(existingHooks.hooks?.PreToolUse),
      entry(command('guard --hook-protocol=codex'), 5, {}, 'Bash')
    ]
  }
};
const hooksText = `${JSON.stringify(hooksDocument, null, 2)}\n`;

// ── config.toml ──────────────────────────────────────────────────────────────
const parseToml = (text: string, label: string): TomlDocument => {
  try {
    return Bun.TOML.parse(text) as TomlDocument;
  } catch (err) {
    throw new Error(`${label} is not valid TOML: ${err instanceof Error ? err.message : String(err)}`);
  }
};

/** The key path of a `[table]` / `[[array]]` header line, bare or quoted segments alike; undefined for other lines. */
const headerPath = (line: string): string[] | undefined => {
  const match = /^\s*\[\[?\s*(.+?)\s*\]\]?\s*(?:#.*)?$/.exec(line);
  return match ? [...match[1].matchAll(/"([^"]*)"|'([^']*)'|([^.\s]+)/g)].map((m) => m[1] ?? m[2] ?? m[3]) : undefined;
};
/** The tables this script owns outright; everything under them is regenerated. */
const OWNED_TABLES: string[][] = [
  ['mcp_servers', pluginName],
  ...OWNED_SERVERS.map((name) => ['mcp_servers', name]),
  ['permissions', pluginName],
  ['shell_environment_policy']
];
/** The top-level keys it sets when absent; an operator's own value is kept. */
const OWNED_KEYS: Record<string, string | number> = {
  default_permissions: pluginName,
  approval_policy: 'on-request',
  approvals_reviewer: 'user',
  model: CODEX_MODEL,
  model_reasoning_effort: CODEX_EFFORT,
  // Codex reads 32,768 bytes of AGENTS.md by default and drops the rest with only a log warning.
  project_doc_max_bytes: 65_536
};
interface OwnedTableKeys {
  label: string;
  keys: Record<string, string[] | string | boolean | number>;
}
/** Keys set inside a named table when absent; an operator's own value is kept. */
const OWNED_TABLE_KEYS: Record<string, OwnedTableKeys> = {
  tui: {
    label: 'the status line',
    keys: {
      status_line: ['model-with-reasoning', 'current-dir', 'git-branch', 'approval-mode', 'context-used'],
      status_line_use_colors: true,
      // Codex's full-screen mode hides the terminal's scrollback, so earlier output can't be selected.
      alternate_screen: 'never'
    }
  },
  features: { label: 'the skill description setting', keys: { omit_skill_descriptions: false } },
  // Codex caps the explicit skills budget at 10,000 tokens and trims descriptions to fit.
  skills: { label: 'the skills context budget', keys: { max_context_tokens: 10_000 } },
  // Codex's docs list the keys a project config can't set (otel, notify, providers); these two aren't
  // among them, so the home turns them off for its own sessions whatever the user's config says.
  analytics: { label: 'usage analytics', keys: { enabled: false } },
  feedback: { label: 'feedback uploads', keys: { enabled: false } }
};
const isTable = (value: unknown): boolean =>
  Array.isArray(value) ? value.every(isTable) : typeof value === 'object' && value !== null;
const isOwnedHeader = (path: string[]): boolean =>
  OWNED_TABLES.some((owned) => owned.every((segment, index) => path[index] === segment));
/** Drop the owned tables with the blank lines that separated them, leaving every other line untouched. */
const withoutOwnedTables = (text: string): string => {
  const kept: string[] = [];
  let dropping = false;
  for (const line of text.split('\n')) {
    const path = headerPath(line);
    if (path) {
      const wasDropping = dropping;
      dropping = isOwnedHeader(path);
      if (dropping) {
        while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
      } else if (wasDropping && kept.length > 0 && kept[kept.length - 1].trim() !== '') {
        kept.push('');
      }
    }
    if (!dropping) kept.push(line);
  }
  return kept.join('\n');
};

const tomlString = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const tomlScalar = (key: string, value: unknown): string => {
  const name = /^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key);
  if (typeof value === 'string') return `${name} = ${tomlString(value)}`;
  if (typeof value === 'number' || typeof value === 'boolean') return `${name} = ${String(value)}`;
  if (Array.isArray(value) && value.every((item): item is string => typeof item === 'string')) {
    return `${name} = [${value.map(tomlString).join(', ')}]`;
  }
  throw new Error(
    `${configPath}: ${key} carries a value this script cannot rewrite; move it out of the agent's tables and rerun`
  );
};
/** The table at a path in a TOML document, or an empty one when there is none. */
const tableAt = (document: unknown, ...keys: string[]): Record<string, unknown> => {
  const found = valueAt(document, ...keys);
  return isRecord(found) ? found : {};
};
// Read blocks the operator set for the whole machine only add to the home's own. Codex applies one permission profile,
// never the operator's beside the home's, so those that can't shut the agent out are copied in on every run; a
// user-level file that doesn't parse adds nothing and is named in the notes.
const userClaude = readUserSettings(claudeUserSettingsPath);
const userCodex = ((): { config: TomlDocument; problem?: string } => {
  try {
    return { config: parseToml(readTextIfExists(userConfigPath), userConfigPath) };
  } catch (err) {
    return { config: {}, problem: err instanceof Error ? err.message : String(err) };
  }
})();
/** A rule's path in one spelling. One that starts with `..` is relative to where a session starts, which is the home. */
const spelled = (glob: string): string => {
  const path = plainPath(expandTilde(glob));
  return path.split('/')[0] === '..' ? join(homeDir, path) : path;
};
/** A profile's file rules as one flat list of paths, those in a folder's own table under that folder. */
const flatRules = (filesystem: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(filesystem).flatMap(([folder, access]) =>
      Object.entries(isRecord(access) ? access : { '.': access }).map(([glob, inner]) => [
        spelled(folder === ':workspace_roots' ? glob : `${folder}/${glob}`),
        inner
      ])
    )
  );
/** A profile's file rules over those of the profiles it extends; one of Codex's own has no table here, so adds none. */
const profileRules = (name: unknown, under: string[] = []): Record<string, unknown> => {
  if (typeof name !== 'string' || under.includes(name)) {
    return {};
  }
  const profile = tableAt(userCodex.config, 'permissions', name);
  return { ...profileRules(profile.extends, [...under, name]), ...flatRules(tableAt(profile, 'filesystem')) };
};
const homeDenies = denyGlobs(settingList('deny'), { base: homeDir }).map(spelled);
const userDenies = [
  ...denyGlobs(stringsOf(valueAt(userClaude.settings, 'permissions', 'deny')), {
    base: dirname(claudeUserSettingsPath)
  }).map(spelled),
  ...Object.entries(profileRules(userCodex.config.default_permissions))
    .filter(([, access]) => access === 'deny' || access === 'none')
    .map(([glob]) => glob)
];
const workFolders = [homeDir, ...workspaceRoots].map(resolvedPath);
/**
 * Whether a block lies wholly apart from every folder the agent works in, judged by its path up to the first wildcard.
 * Only such a one is carried over, so no reading Codex gives a path can shut the agent out of its own work.
 */
const apart = (glob: string): boolean => {
  const fixed = resolvedPath(fixedPrefix(glob) || '/');
  return isAbsolute(glob) && !workFolders.some((folder) => isInside(fixed, folder) || isInside(folder, fixed));
};
// Every home's own rules, which a home not upgraded yet may still hold only at user level.
const baselineDenies = denyGlobs(readBaseline().deny).map(spelled);
const denies = [
  ...new Set([...homeDenies, ...userDenies.filter((glob) => apart(glob) || baselineDenies.includes(glob))])
];
const deniesWhere = (matches: (glob: string) => boolean): Record<string, string> =>
  Object.fromEntries(denies.filter(matches).map((glob) => [glob, 'deny']));
/** The home's file rules, each path once: a deny replaces the `read` or `write` the home would have by default. */
const fileRules: Record<string, string> = {
  [resolve(homeDir, RUNTIME_DIR, 'secrets')]: 'deny',
  // Read outside the sandbox: the tool server's environment, this file's servers, and what a bun command typed in the
  // home preloads. Codex guards .codex and .agents itself, and a repo's own copies of these stay writable.
  ...Object.fromEntries(['.claude', '.mcp.json', 'bunfig.toml'].map((name) => [resolve(homeDir, name), 'read'])),
  ...deniesWhere((glob) => isAbsolute(glob))
};
const workspaceRules: Record<string, string> = {
  '.git': 'write',
  [`**/${RUNTIME_DIR}/secrets/**`]: 'deny',
  '**/*.env': 'deny',
  '**/.env.*': 'deny',
  ...deniesWhere((glob) => !isAbsolute(glob))
};
const held = (glob: string): boolean => fileRules[glob] === 'deny' || workspaceRules[glob] === 'deny';
const leftOut = [...new Set(userDenies)].filter((glob) => !held(glob) && !held(`**/${glob}`));
/** Whether a block left out stays within a work folder, or names something in one, so a home could hold it safely. */
const withinWork = (glob: string): boolean => {
  const fixed = resolvedPath(fixedPrefix(glob) || '/');
  return isAbsolute(glob)
    ? workFolders.every((folder) => !isInside(folder, fixed))
    : !glob.startsWith(':') && /\w/.test(glob);
};
const holdable = leftOut.filter(withinWork);
const tooWide = leftOut.filter((glob) => !withinWork(glob));
const ruleLines = (rules: Record<string, string>): string[] =>
  Object.entries(rules).map(([glob, access]) => `${tomlString(glob)} = ${tomlString(access)}`);
const existingConfig = readTextIfExists(configPath);
const existingTables = parseToml(existingConfig, configPath);
const legacySandboxKeys = ['sandbox_mode', 'sandbox_workspace_write'].filter((key) => key in existingTables);
if (legacySandboxKeys.length > 0) {
  throw new Error(
    `${configPath} sets ${legacySandboxKeys.join(' and ')}, which Codex does not combine with a permission profile; remove them (the profile carries the sandbox) and rerun`
  );
}
/** Whatever the operator added to the agent's own tables (a startup timeout, an extra env var) survives regeneration. */
const keptEntries = (path: string[], own: string[]): string[] =>
  Object.entries(tableAt(existingTables, ...path))
    .filter(([key]) => !own.includes(key))
    .map(([key, value]) => tomlScalar(key, value));

/**
 * A server's per-tool tables: the operator's own kept (Codex writes `approve` there for "Always allow"),
 * and every tool `permissions.ask` or `alwaysAsked` names set to prompt, since Claude Code's ask beats its allow too.
 */
const toolTables = (server: string, rulePrefix: string, alwaysAsked: string[] = []): string[] => {
  const asked = [
    ...settingList('ask')
      .filter((rule) => rule.startsWith(rulePrefix))
      .map((rule) => rule.slice(rulePrefix.length))
      .filter((tool) => /^[A-Za-z0-9_-]+$/.test(tool)),
    ...alwaysAsked
  ];
  const existing = valueAt(existingTables, 'mcp_servers', server, 'tools');
  const own = isRecord(existing) ? existing : {};
  return [...new Set([...Object.keys(own), ...asked])].flatMap((tool) => {
    const kept = isRecord(own[tool]) ? own[tool] : {};
    const entries = asked.includes(tool) ? { ...kept, approval_mode: 'prompt' } : kept;
    return [
      `[mcp_servers.${server}.tools.${/^[A-Za-z0-9_-]+$/.test(tool) ? tool : tomlString(tool)}]`,
      ...Object.entries(entries).map(([key, value]) => tomlScalar(key, value)),
      ''
    ];
  });
};

/** The agent's own env for the model's shell: `AGENT_HOME` plus the home's `AGENT_*` settings, never a credential. */
const shellEnv: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(settingsEnv).filter(
      ([key]) => key.startsWith('AGENT_') && !/KEY|SECRET|TOKEN|PASSWORD|CRED|PRIVATE|DSN|^AGENT_DB_/i.test(key)
    )
  ),
  AGENT_HOME: homeDir
};
const existingSet = tableAt(existingTables, 'shell_environment_policy', 'set');
const mergedSet: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(existingSet).filter(
      (pair): pair is [string, string] => typeof pair[1] === 'string' && !pair[0].startsWith('AGENT_')
    )
  ),
  ...shellEnv
};
const inlineTable = (entries: Record<string, string>): string =>
  `{ ${Object.entries(entries)
    .map(([key, value]) => `${/^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key)} = ${tomlString(value)}`)
    .join(', ')} }`;

/** A mirrored server as Codex registers it; the operator's own keys in its table (a startup timeout, an env var) survive. */
const serverTables = Object.entries(mirroredServers).flatMap(([name, server]) => {
  const envLines = [
    ...Object.entries(server.env).map(([key, value]) => tomlScalar(key, value)),
    ...keptEntries(['mcp_servers', name, 'env'], Object.keys(server.env))
  ];
  return [
    `[mcp_servers.${name}]`,
    `command = ${tomlString(server.command)}`,
    `args = [${server.args.map(tomlString).join(', ')}]`,
    ...keptEntries(['mcp_servers', name], ['command', 'args', 'env', 'tools']),
    ...(envLines.length > 0 ? ['', `[mcp_servers.${name}.env]`, ...envLines] : []),
    '',
    ...toolTables(name, `mcp__${name}__`)
  ];
});

/**
 * Set when absent, so an operator's own value is kept. A browser flow, a transcription or a long query outlasts
 * Codex's 60-second tool limit, and a cold start its 10 seconds. The agent's own tools run unasked, as Claude Code
 * pre-allows them, while the per-tool `prompt` entries below still ask for the ones the home asks about.
 */
const SERVER_DEFAULTS = { tool_timeout_sec: 600, startup_timeout_sec: 30, default_tools_approval_mode: 'approve' };

const agentTables = [
  `[mcp_servers.${pluginName}]`,
  'command = "bun"',
  `args = [${[bunConfig, bunNoEnv, resolve(pluginRoot, 'src', 'server.ts'), WIRING_WRITE_FLAG].map(tomlString).join(', ')}]`,
  ...Object.entries(SERVER_DEFAULTS)
    .filter(([key]) => valueAt(existingTables, 'mcp_servers', pluginName, key) === undefined)
    .map(([key, value]) => tomlScalar(key, value)),
  ...keptEntries(['mcp_servers', pluginName], ['command', 'args', 'env', 'tools']),
  '',
  `[mcp_servers.${pluginName}.env]`,
  `AGENT_HOME = ${tomlString(homeDir)}`,
  'PLAYWRIGHT_BROWSERS_PATH = "0"',
  ...keptEntries(['mcp_servers', pluginName, 'env'], ['AGENT_HOME', 'PLAYWRIGHT_BROWSERS_PATH']),
  '',
  ...toolTables(pluginName, `mcp__plugin_${pluginName}_${claudeServer}__`, [WIRING_WRITE]),
  ...serverTables,
  // The posture: write the home and its repos, commit in them, reach the network, never read the
  // secrets store. An approved escalation does not lift a profile (verified on 0.153), so every
  // writable root and the network have to be granted here or they are unreachable.
  `[permissions.${pluginName}]`,
  `description = ${tomlString(`${pluginName} home: write the home and its repos, commit in them, never read the secrets store`)}`,
  'extends = ":workspace"',
  '',
  `[permissions.${pluginName}.filesystem]`,
  ...ruleLines(fileRules),
  '',
  `[permissions.${pluginName}.filesystem.":workspace_roots"]`,
  ...ruleLines(workspaceRules),
  '',
  `[permissions.${pluginName}.network]`,
  'enabled = true',
  ...(workspaceRoots.length > 0
    ? ['', `[permissions.${pluginName}.workspace_roots]`, ...workspaceRoots.map((root) => `${tomlString(root)} = true`)]
    : []),
  '',
  '[shell_environment_policy]',
  ...keptEntries(['shell_environment_policy'], ['set']),
  `set = ${inlineTable(mergedSet)}`,
  ''
].join('\n');

const otherConfig = withoutOwnedTables(existingConfig).trim();
for (const owned of OWNED_TABLES) {
  if (valueAt(parseToml(otherConfig, configPath), ...owned) !== undefined) {
    throw new Error(
      `${configPath} defines ${owned.join('.')} in a form this script does not rewrite (inline table or dotted keys); remove it by hand and rerun`
    );
  }
}
const homeModel = typeof existingTables.model === 'string' ? existingTables.model : CODEX_MODEL;
const windowKeys = contextWindowKeys(homeModel, catalogModels(modelsCachePath));
/** The home model's whole context window, when Codex's catalog lists one past its default; either key already set keeps both. */
const wholeWindow = Object.keys(windowKeys).some((key) => key in existingTables) ? {} : windowKeys;
const topLevelKeys = { ...OWNED_KEYS, ...wholeWindow };
const missingKeys = Object.entries(topLevelKeys).filter(([key]) => !(key in existingTables));
// Top-level keys must precede the first table, or TOML files them under whatever table came last.
const topKeys = missingKeys.map(([key, value]) => tomlScalar(key, value)).join('\n');
// Missing keys go inside an existing `[table]` header, since TOML refuses a second one. A table
// that only holds sub-tables (`[tui.keymap]`, `[[skills.config]]`) gets its own header appended,
// which TOML allows after the sub-tables; one written another way (inline table, dotted keys) is
// left as it is.
const otherLines = otherConfig.split('\n');
const tableFills = Object.entries(OWNED_TABLE_KEYS).map(([table, { label, keys }]) => {
  const existing = tableAt(existingTables, table);
  const missing = Object.entries(keys)
    .filter(([key]) => !(key in existing))
    .map(([key, value]) => tomlScalar(key, value));
  const headerAt = otherLines.findIndex((line) => headerPath(line)?.join('.') === table);
  const inline =
    headerAt === -1 && table in existingTables && !otherLines.some((line) => headerPath(line)?.[0] === table);
  return { table, label, hint: `${table}.${Object.keys(keys)[0]}`, missing, headerAt, inline };
});
const operatorConfig = tableFills
  .filter(({ headerAt }) => headerAt !== -1)
  .toSorted((a, b) => b.headerAt - a.headerAt)
  .reduce((lines, { headerAt, missing }) => lines.toSpliced(headerAt + 1, 0, ...missing), otherLines)
  .join('\n');
const fills = tableFills
  .filter(({ missing, inline }) => missing.length > 0 && !inline)
  .map(({ table, missing, headerAt }) => ({ headerAt, text: [`[${table}]`, ...missing].join('\n') }));
const newTables = fills.filter(({ headerAt }) => headerAt === -1).map(({ text }) => text);
/** Every line this script adds, without the operator's. */
const ownText = [topKeys, ...fills.map(({ text }) => text), agentTables].filter(Boolean).join('\n\n');
const configText = [topKeys, operatorConfig, ...newTables, agentTables].filter(Boolean).join('\n\n');
const generatedTables = parseToml(configText, 'the generated config');
if (valueAt(generatedTables, 'mcp_servers', pluginName, 'env', 'AGENT_HOME') !== homeDir) {
  throw new Error(`the generated ${configPath} does not register this home; nothing written`);
}
/** Everything this script does not own, for the equality check. */
const withoutOwn = (document: TomlDocument): TomlDocument => {
  const rest: TomlDocument = { ...document };
  for (const key of Object.keys(topLevelKeys)) delete rest[key];
  for (const [table, { keys }] of Object.entries(OWNED_TABLE_KEYS)) {
    const inner = { ...((rest[table] as TomlDocument | undefined) ?? {}) };
    for (const key of Object.keys(keys)) delete inner[key];
    if (Object.keys(inner).length > 0) rest[table] = inner;
    else delete rest[table];
  }
  for (const [table, name] of OWNED_TABLES) {
    if (name === undefined) {
      delete rest[table];
      continue;
    }
    const inner = { ...((rest[table] as TomlDocument | undefined) ?? {}) };
    delete inner[name];
    if (Object.keys(inner).length > 0) rest[table] = inner;
    else delete rest[table];
  }
  return rest;
};
if (JSON.stringify(withoutOwn(existingTables)) !== JSON.stringify(withoutOwn(generatedTables))) {
  throw new Error(`${configPath}: rewriting it would change a setting outside the agent's own tables; nothing written`);
}
const userSandboxKeys = ['sandbox_mode', 'sandbox_workspace_write'].filter((key) => key in userCodex.config);
const notes = [
  ...[userClaude.problem, userCodex.problem].flatMap((problem) =>
    problem ? [`${problem}; the read blocks it sets for every project were not added to this home's`] : []
  ),
  ...(holdable.length > 0
    ? [
        `your user-level settings also block paths where the agent works, which this home leaves out. To hold them here too, add these to permissions.deny in ${resolve(homeDir, '.claude', 'settings.json')}: ${holdable.map((glob) => `Read(${isAbsolute(glob) ? `/${claudeForm(glob)}` : glob})`).join(', ')}`
      ]
    : []),
  ...(tooWide.length > 0
    ? [
        `your user-level settings also block ${tooWide.map((glob) => (glob === '.' ? 'the whole workspace' : glob)).join(', ')}, which this home leaves out: each can take in a whole folder the agent works in, and would shut it out`
      ]
    : []),
  ...(wholeWindow.model_context_window !== undefined
    ? [
        `sessions here now use ${homeModel}'s whole context window (${wholeWindow.model_context_window} tokens), which can cost more; for a smaller one, set model_context_window and model_auto_compact_token_limit in ${configPath}`
      ]
    : []),
  ...(userSandboxKeys.length > 0
    ? [
        `${userConfigPath} sets ${userSandboxKeys.join(' and ')}; this home's profile overrides it for sessions started here, and Codex does not combine sandbox_mode with a profile`
      ]
    : []),
  ...tableFills
    .filter(({ missing, inline }) => missing.length > 0 && inline)
    .map(
      ({ table, label, hint }) =>
        `${configPath} defines ${table} without a [${table}] header, so ${label} was not added; set ${hint} there yourself`
    ),
  ...Object.entries(OWNED_KEYS)
    .filter(([key, value]) => key in existingTables && existingTables[key] !== value)
    .map(
      ([key, value]) =>
        `${key} is ${JSON.stringify(existingTables[key])} in ${configPath}; the recommended value is "${value}" and yours was kept`
    ),
  ...OWNED_SERVERS.filter(
    (name) => !(name in mirroredServers) && valueAt(existingTables, 'mcp_servers', name) !== undefined
  ).map(
    (name) =>
      `[mcp_servers.${name}] was removed from ${configPath}: the home's .mcp.json no longer registers ${name}, or Claude Code doesn't run it`
  ),
  ...interpolatingServers.map(
    (name) =>
      `${name} was not mirrored into ${configPath}: its .mcp.json entry uses \${VAR}, which Claude Code fills in and Codex does not`
  )
];

// ── rules ────────────────────────────────────────────────────────────────────
const rule = (prefix: string, decision: 'prompt' | 'forbidden'): string =>
  [
    'prefix_rule(',
    `    pattern = [${prefix
      .split(/\s+/)
      .map((word) => JSON.stringify(word))
      .join(', ')}],`,
    `    decision = "${decision}",`,
    `    justification = ${JSON.stringify(
      decision === 'prompt'
        ? `${prefix} waits for the operator, as it does under Claude Code`
        : `${prefix} is denied in this home, as it is under Claude Code`
    )},`,
    ')'
  ].join('\n');
// Codex applies the most restrictive matching rule, so a forbidden prefix wins over a prompt one beneath it.
const rulesText =
  [
    `# Generated by the ${pluginName} plugin from this home's Claude permissions.ask and permissions.deny; regenerated by init and upgrade.`,
    '# Your own rules belong in another file in this directory: Codex loads every .rules file here.',
    ...askPrefixes.map((prefix) => rule(prefix, 'prompt')),
    ...denyPrefixes.map((prefix) => rule(prefix, 'forbidden'))
  ].join('\n\n') + '\n';

// ── agents ───────────────────────────────────────────────────────────────────
// A Codex plugin can't ship agents (openai/codex#18988), so each plugin agent becomes one of the home's custom agents,
// named with the plugin's prefix so it never takes an operator agent's name. Codex has no per-agent tool list; an agent
// whose list leaves out the shell gets Codex's shell turned off.
const tomlText = (text: string): string => (text.includes("'''") ? JSON.stringify(text) : `'''\n${text}'''`);
const pluginAgents = resolve(pluginRoot, 'agents');
const agentFiles = new Map(
  (existsSync(pluginAgents) ? readdirSync(pluginAgents) : [])
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => {
      const raw = readFileSync(resolve(pluginAgents, file), 'utf-8');
      const [, block = '', body = ''] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw) ?? [];
      const meta: unknown = Bun.YAML.parse(block);
      const field = (key: string): unknown => (isRecord(meta) ? meta[key] : undefined);
      const name = String(field('name') ?? file.replace(/\.md$/, ''));
      const tools = field('tools');
      const noShell = Array.isArray(tools) && !tools.includes('Bash');
      const text = [
        `${codexAgentHeader(pluginName)} from its agents/${file}; regenerated by init and upgrade.`,
        `name = ${tomlString(codexAgentName(name, pluginName))}`,
        `description = ${tomlString(String(field('description') ?? ''))}`,
        `developer_instructions = ${tomlText(body.trimStart())}`,
        ...(noShell ? ['', '[features]', 'shell_tool = false'] : [])
      ].join('\n');
      return [codexAgentFile(homeDir, name, pluginName), `${text}\n`] as const;
    })
);

// ── write ────────────────────────────────────────────────────────────────────
const differs = (path: string, text: string): boolean => !existsSync(path) || readFileSync(path, 'utf-8') !== text;
const writeIfChanged = (path: string, text: string): { path: string; changed: boolean } => {
  const changed = differs(path, text);
  if (changed) {
    writeFileAtomic(path, text);
  }
  return { path, changed };
};

if (!args.includes('--write')) {
  process.stdout.write(hooksText);
} else {
  const verdict = args.includes('--check') && differs(configPath, configText) ? askCodex(ownText, pluginName) : undefined;
  if (verdict?.kind === 'refused') {
    throw new Error(`Codex refuses the config made for this home, so nothing was written: ${verdict.said}`);
  }
  const checkNotes =
    verdict?.kind === 'unchecked'
      ? [
          `Codex wasn't asked whether it accepts this config: ${verdict.why}. If a Codex session won't start in this home, the restore line puts the old files back`
        ]
      : [];
  // The server first: hooks that outlive a failed config write would point at nothing.
  const wiring: [string, string][] = [
    [configPath, configText],
    [rulesPath, rulesText],
    [hooksPath, hooksText]
  ];
  const changes = wiring.some(([path, text]) => differs(path, text));
  const copies = changes ? backUp(homeDir, 'codex', wiring.map(([path]) => path), flag('backup')) : undefined;
  const [mcp, rules, hooks] = withUndo(copies, () => wiring.map(([path, text]) => writeIfChanged(path, text)));
  // A name an operator's own agent already holds stays theirs.
  const taken = [...agentFiles.keys()].filter((path) => existsSync(path) && !ownsCodexAgentFile(path, pluginName));
  const agents = [...agentFiles]
    .filter(([path]) => !taken.includes(path))
    .map(([path, text]) => writeIfChanged(path, text));
  // An agent the plugin no longer ships leaves with its file.
  const agentsDir = codexAgentsDir(homeDir);
  (existsSync(agentsDir) ? readdirSync(agentsDir) : [])
    .filter((file) => file.endsWith('.toml'))
    .map((file) => resolve(agentsDir, file))
    .filter((path) => !agentFiles.has(path) && ownsCodexAgentFile(path, pluginName))
    .forEach((path) => rmSync(path));
  const agentNotes = taken.map(
    (path) =>
      `${path} is an agent of your own, so the plugin's agent of that name was not written; rename yours to let it`
  );
  const profile = {
    name: pluginName,
    workspaceRoots,
    rules: askPrefixes,
    forbidden: denyPrefixes,
    servers: Object.keys(mirroredServers)
  };
  const entries = Object.values(hooksDocument.hooks ?? {})
    .flat()
    .flatMap((group) => group.hooks)
    .filter(isAgentEntry).length;
  process.stdout.write(
    `${JSON.stringify({ hooks, mcp, rules, agents, entries, profile, notes: [...notes, ...agentNotes, ...checkNotes], ...copies })}\n`
  );
}
