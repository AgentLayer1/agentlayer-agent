#!/usr/bin/env bun
/**
 * The recommended user-level Codex settings, as a paste-ready note, for the sessions that start outside
 * any agent home. A home carries its own (`codex-setup.ts`) and needs none of these, but for the telemetry
 * export (`otel`), which Codex ignores in a project config. The plugin writes no user-global file but
 * for the status line choice `codex_setup` has Codex save, so this prints what is missing and,
 * with `--out`, saves a note the operator can open after the session. Print-only itself.
 * The home's own footer items are written by `codex-setup.ts`, not recommended here.
 * The model is the home's to choose, so it is recommended only to move off a past home default.
 * The context window is recommended from Codex's own model catalog cache: the default window
 * is well under the `max_context_window` the catalog serves, and a larger request is clamped to
 * that cap, so the note asks for exactly the cap.
 *
 * Beyond the keys, two files are recommended while absent: a user-level permission profile
 * built from the Claude user settings' `Read(…)` denies (credential stores, `.env` variants),
 * and a rules file that prompts on the shell commands Claude's `permissions.ask` gates.
 * Neither names an agent: they govern every Codex session that is not an agent home, which
 * carries its own generated profile.
 *
 * Usage: codex-user-config.ts --home <dir> [--config <file>] [--claude-settings <file>] [--rules <file>] [--models-cache <file>] [--out <file>]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readUserSettings, userSettingsPath } from '../../../src/home/settings-scope';
import { codexDataDir } from '../../../src/hosts/adapters/codex/host';
import { isRecord, valueAt } from '../../../src/shared/json-block';
import {
  catalogModels,
  codexRecommendations,
  PROFILE,
  ruleJustification,
  type Recommendation,
  type Toml
} from './codex-recommended';
import { plainPath } from './wiring';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const home = flag('home');
if (!home) {
  process.stderr.write(
    'usage: codex-user-config.ts --home <dir> [--config <file>] [--claude-settings <file>] [--rules <file>] [--models-cache <file>] [--out <file>]\n'
  );
  process.exit(2);
}
const configPath = flag('config') ?? resolve(codexDataDir(), 'config.toml');
const rulesPath = flag('rules') ?? resolve(codexDataDir(), 'rules', 'default.rules');
const modelsCachePath = flag('models-cache') ?? resolve(codexDataDir(), 'models_cache.json');

let unreadable: string | undefined;
const readToml = (path: string): Toml => {
  if (!existsSync(path)) return {};
  try {
    return Bun.TOML.parse(readFileSync(path, 'utf-8')) as Toml;
  } catch (err) {
    unreadable = err instanceof Error ? err.message : String(err);
    return {};
  }
};
const config = readToml(configPath);
const { settings: claudeSettings, problem: claudeProblem } = readUserSettings(flag('claude-settings'));
const claudeUser = claudeSettings as { permissions?: { deny?: unknown; ask?: unknown } };
const claudeList = (key: 'deny' | 'ask'): string[] => {
  const list = claudeUser.permissions?.[key];
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
};

const catalog = catalogModels(modelsCachePath);
const recommendations: Recommendation[] = codexRecommendations(home, config, catalog);
/** The quoted TOML table a three-deep path lives in: `projects."<home>"`. */
const tableOf = (path: string[]): string => `${path[0]}.${JSON.stringify(path[1])}`;
const keyLabel = (item: Recommendation): string =>
  item.path.length === 3 ? `${tableOf(item.path)}.${item.path[2]}` : item.path.join('.');

const missing = recommendations.filter((item) => valueAt(config, ...item.path) !== item.value);
const tomlValue = (value: string | number | boolean): string =>
  typeof value === 'string' ? JSON.stringify(value) : String(value);
/** `key = value`, marked when the key is already set, since TOML refuses a second one. */
const assignment = (item: Recommendation, key: string): string => {
  const current = valueAt(config, ...item.path);
  const line = `${key} = ${tomlValue(item.value)}`;
  return typeof current === 'string' || typeof current === 'number' || typeof current === 'boolean'
    ? `${line}   # replaces your ${key} = ${tomlValue(current)}`
    : line;
};
const block = (): string => {
  const top = missing.filter((item) => item.path.length === 1).map((item) => assignment(item, item.path[0]));
  const tables = [...new Set(missing.filter((item) => item.path.length === 2).map((item) => item.path[0]))].map(
    (table) =>
      [
        // TOML refuses a second [table] header: an existing table takes the keys inside it.
        isRecord(config[table]) ? `# inside your existing [${table}] table:` : `[${table}]`,
        ...missing
          .filter((item) => item.path[0] === table && item.path.length === 2)
          .map((item) => assignment(item, item.path[1]))
      ].join('\n')
  );
  const nested = [...new Set(missing.filter((item) => item.path.length === 3).map((item) => tableOf(item.path)))].map(
    (table) => {
      const rows = missing.filter((item) => item.path.length === 3 && tableOf(item.path) === table);
      const present = rows.some((item) => isRecord(valueAt(config, ...item.path.slice(0, 2))));
      return [
        present ? `# inside your existing [${table}] table:` : `[${table}]`,
        ...rows.map((item) => assignment(item, item.path[2]))
      ].join('\n');
    }
  );
  return [...(top.length ? [top.join('\n')] : []), ...tables, ...nested].join('\n\n');
};

const claudeFolder = dirname(flag('claude-settings') ?? userSettingsPath());
/**
 * Claude `Read(…)` denies as Codex globs: `~/x` stays literal (Codex expands it), `//x` is absolute, `/x` starts from the
 * folder of the settings, and the rest is workspace-relative.
 */
const denyGlobs = claudeList('deny')
  .map((pattern) => /^Read\((.+)\)$/.exec(pattern)?.[1] ?? '')
  .filter(Boolean)
  .map((glob) => plainPath(glob.startsWith('//') ? glob.slice(1) : glob.startsWith('/') ? join(claudeFolder, glob) : glob));
/** Relative to wherever a session starts, which Codex has no way to say for every project. */
const unplaced = denyGlobs.filter((glob) => glob.split('/')[0] === '..');
const isAbsolute = (glob: string): boolean => glob.startsWith('/') || glob.startsWith('~/');
const absoluteDenies = [...new Set(denyGlobs.filter(isAbsolute))];
const relativeDenies = [
  ...new Set([
    '**/*.env',
    '**/.env.*',
    ...denyGlobs.filter((glob) => !isAbsolute(glob) && !unplaced.includes(glob))
  ])
];
/** None from Claude settings that can't be read: it would look complete and block no credentials. */
const profileBlock =
  'default_permissions' in config || claudeProblem
    ? ''
    : [
        `default_permissions = "${PROFILE.name}"`,
        '',
        `[permissions.${PROFILE.name}]`,
        `description = ${JSON.stringify(PROFILE.description)}`,
        'extends = ":workspace"',
        '',
        `[permissions.${PROFILE.name}.filesystem]`,
        ...absoluteDenies.map((glob) => `${JSON.stringify(glob)} = "deny"`),
        '',
        `[permissions.${PROFILE.name}.filesystem.":workspace_roots"]`,
        // The operator's own block on `.git` replaces the default: Codex refuses a file that names one path twice.
        ...(relativeDenies.includes('.git') ? [] : ['".git" = "write"']),
        ...relativeDenies.map((glob) => `${JSON.stringify(glob)} = "deny"`),
        '',
        `[permissions.${PROFILE.name}.network]`,
        'enabled = true'
      ].join('\n');

const askPrefixes = [
  ...new Set(
    claudeList('ask')
      .map((pattern) => /^Bash\((.+)\)$/.exec(pattern)?.[1] ?? '')
      .map((body) => body.replace(/\s*:?\*$/, '').trim())
      .filter((body) => body && !/[*?[\]{}]/.test(body))
  )
];
const rule = (prefix: string): string =>
  [
    'prefix_rule(',
    `    pattern = [${prefix
      .split(/\s+/)
      .map((word) => JSON.stringify(word))
      .join(', ')}],`,
    '    decision = "prompt",',
    `    justification = ${JSON.stringify(ruleJustification(prefix))},`,
    ')'
  ].join('\n');
const rulesBlock = existsSync(rulesPath) || askPrefixes.length === 0 ? '' : askPrefixes.map(rule).join('\n\n');

const status = unreadable
  ? 'unreadable'
  : missing.length === 0 && !profileBlock && !rulesBlock && !claudeProblem
    ? 'current'
    : Object.keys(config).length === 0
      ? 'absent'
      : 'partial';
const report = {
  status,
  configPath,
  unreadable: unreadable ?? null,
  claudeProblem: claudeProblem ?? null,
  missing: missing.map((item) => ({ key: keyLabel(item), value: item.value, why: item.why })),
  block: block(),
  profileBlock,
  rulesPath,
  rulesBlock,
  optIn:
    '# approvals_reviewer = "auto_review"   # let a reviewer model answer prompts instead of you; on this plugin\'s tests it denied named pushes and local commits, so it stays opt-in'
};

const note = (): string => {
  const lines = [
    `# Codex user settings for ${home}`,
    '',
    `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC by the plugin. Beyond the status line, which Codex`,
    `saves for it, the plugin never edits \`${configPath}\` or \`${rulesPath}\`; every line below is yours to paste.`,
    'The agent does not need them: its home carries its own permissions, model and window. They give every other',
    'Codex session on this machine the same, and the `otel` switches cover the agent too, since Codex ignores',
    'those in a project config.',
    ''
  ];
  if (status === 'unreadable') {
    lines.push(`**Status: unreadable.** \`${configPath}\` did not parse (${unreadable}); fix it first, then rerun.`);
  } else if (missing.length === 0) {
    lines.push('**Keys: current.** Every recommended key is already set.');
  } else {
    lines.push(
      `**Keys: ${missing.length} of ${recommendations.length} recommended keys are missing or differ.**`,
      'Top-level keys go above the first `[table]` in the file. A table you already have is marked below: put',
      'those keys inside it, since TOML refuses a second header for the same table. A line marked `# replaces`',
      'changes a key you already have: edit that line in place rather than adding a second one.',
      '',
      '```toml',
      report.block,
      '```',
      '',
      '| Key | Why |',
      '|---|---|',
      ...missing.map((item) => `| \`${keyLabel(item)}\` | ${item.why} |`)
    );
  }
  if (claudeProblem) {
    lines.push(
      '',
      `**Left out:** the permission profile and rules file built from your Claude settings. ${claudeProblem}. Fix it, then rerun.`
    );
  }
  if (profileBlock) {
    lines.push(
      '',
      '## A user-level permission profile',
      '',
      `No \`default_permissions\` in \`${configPath}\`. This profile, built from the Read denies in your Claude user`,
      'settings, gives every non-agent Codex session the same posture: credentials and `.env` files refused by',
      'policy, commits routine, network on. Agent homes keep their own generated profile. The first line goes',
      'above your first `[table]`:',
      '',
      '```toml',
      profileBlock,
      '```',
      ...(unplaced.length > 0
        ? ['', `Not in it: ${unplaced.map((glob) => `\`${glob}\``).join(', ')}. Codex can't hold a path that starts with \`..\`; give its full path instead.`]
        : [])
    );
  }
  if (rulesBlock) {
    lines.push(
      '',
      '## A user-level rules file',
      '',
      `No \`${rulesPath}\`. These rules, built from the \`Bash(…)\` entries in your Claude user settings' ask list,`,
      'prompt you before the same commands in every project; Codex loads every file in that directory and takes',
      'the strictest decision:',
      '',
      '```',
      rulesBlock,
      '```'
    );
  }
  lines.push(
    '',
    '## Opt-in',
    '',
    'Not recommended by default; add it if you want prompts answered by a reviewer model:',
    '',
    '```toml',
    report.optIn,
    '```',
    ''
  );
  return lines.join('\n');
};

const out = flag('out');
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, note());
}
process.stdout.write(`${JSON.stringify({ ...report, notePath: out ?? null }, null, 2)}\n`);
