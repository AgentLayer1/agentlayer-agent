#!/usr/bin/env bun
/**
 * The user-level Antigravity setup, as a paste-ready note: the personal discovery manifest entry that loads this
 * checkout in place, and the CLI settings that keep every session safe wherever it starts (the terminal sandbox on,
 * the home's Claude denies and any the user level adds, the folders and domains the agent works with). Antigravity keeps
 * permission rules only in its user-level settings, so a home's posture lands there; the plugin never writes either
 * file. Until the paste, the policy hook still checks every tool call in a home against its rules, but no terminal sandbox
 * holds what a command it lets through goes on to read.
 * It prints what is missing and, with `--out`, saves a note the operator can open after the session.
 *
 * Path rules name resolved paths and take no globs (a glob breaks every shell command), so a Claude deny with a
 * wildcard becomes its fixed folder when that folder holds none of the agent's work, and otherwise stays with the
 * agent's policy hook, which enforces the pattern itself in a home.
 *
 * Usage: antigravity-user-config.ts --home <dir> [--plugin-root <dir>] [--manifest <file>] [--settings <file>]
 *        [--claude-settings <file>] [--out <file>]
 */
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { readMergedSettings, readSettingsFile, readUserSettings, userSettingsPath } from '../../../src/home/settings-scope';
import { sandboxWritesOf, workRootsOf } from '../../../src/home/work-roots';
import { WIRING, WIRING_WRITE } from '../../../src/hooks/policy';
import { cliSettings, entriesOf, namesCheckout, personalManifest } from '../../../src/hosts/adapters/antigravity/host';
import { mkdirSync, writeFileSync } from '../../../src/shared/home-files';
import { stringsOf, valueAt } from '../../../src/shared/json-block';
import { PLUGIN_SOURCE_ROOT, RUNTIME_DIR, pluginName } from '../../../src/shared/naming';
import { claudeForm, fixedPrefix, isInside, nativeForm, pathKey, resolvedGlob, resolvedPath } from '../../../src/shared/paths';
import { commandCliPath, statusLineSetting, titleSetting, type StatusLineSetting } from '../../../src/statusline/setting';
import { denyGlobs, shellPrefixes } from './wiring';

type Json = Record<string, unknown>;

export interface UserConfigInputs {
  home: string;
  checkout: string;
  /** The user's ~/.gemini/config/plugins.json, parsed ({} when absent). */
  manifest: Json;
  /** The user's ~/.gemini/antigravity-cli/settings.json, parsed ({} when absent). */
  settings: Json;
  /** The user-level Claude settings, parsed. */
  claudeUser: Json;
  /** The folders the home's agent writes outside the home. */
  codeRoots: string[];
  /** The home's Claude settings, parsed and merged. */
  claudeHome: Json;
  /** Every file under a folder, for the wildcard denies a path rule can only name file by file. */
  pathsUnder: (root: string) => string[];
  /** The platform the rules are written for; this machine's when absent. */
  platform?: NodeJS.Platform;
}

export interface UserConfig {
  manifest: 'current' | 'missing' | 'add-entry';
  /** The keys to merge into the CLI settings: only what the user file lacks. */
  settings: {
    enableTerminalSandbox?: true;
    showFeedbackSurvey?: false;
    verbosity?: 'high';
    permissions?: { allow?: string[]; ask?: string[]; deny?: string[] };
    statusLine?: StatusLineSetting;
    title?: StatusLineSetting;
  };
  /** Claude denies a path rule can't hold: denied file by file as they stand today, and by the policy hook inside a home. */
  heldByHook: string[];
}

const GLOB = /[*?[\]{}]/;
const EDIT_TOOLS = ['Edit', 'Write'];
const unique = (items: string[]): string[] => [...new Set(items)];
const insideOneOf = (path: string, folders: Set<string>): boolean => {
  const parent = dirname(path);
  return parent !== path && (folders.has(pathKey(parent)) || insideOneOf(parent, folders));
};
/** Each path once, and none inside another: a folder rule already covers what it holds. */
const outermost = (paths: string[]): string[] => {
  const folders = new Set(paths.map((path) => pathKey(path)));
  return unique(paths).filter((path) => !insideOneOf(path, folders));
};

/** A Claude deny glob as the path a rule can name: itself, or its fixed folder when that neither holds nor sits in the work. */
const ruleTarget = (glob: string, work: string[], platform: NodeJS.Platform): string | undefined => {
  const pattern = glob.replace(/\/\*\*$/, '');
  if (!GLOB.test(pattern)) {
    return isAbsolute(pattern) ? resolvedPath(nativeForm(pattern, platform)) : undefined;
  }
  const fixed = fixedPrefix(pattern);
  if (!fixed || !isAbsolute(fixed)) {
    return undefined;
  }
  const folder = resolvedPath(nativeForm(fixed, platform));
  const broad = [...work, homedir()].some((root) => isInside(root, folder) || isInside(folder, root));
  return broad ? undefined : folder;
};

/**
 * The paths a held glob matches. A relative one holds from every folder a session can start in, and a folder that
 * matches stands for everything in it, as in Claude Code and the policy hook.
 */
const heldPaths = (globs: string[], work: string[], paths: string[], platform: NodeJS.Platform): string[] => {
  // Globs use forward slashes, and an absolute one names a Windows file in Claude's `/c/…` form.
  const slashed = (path: string): string => (platform === 'win32' ? claudeForm(path) : path);
  const patterns = globs
    .flatMap((glob) =>
      isAbsolute(glob)
        ? resolvedGlob(nativeForm(glob, platform))
        : glob.startsWith('**')
          ? glob
          : work.map((folder) => join(folder, glob))
    )
    .map((glob) => new Bun.Glob(slashed(glob).replace(/(.)\/\*\*$/, '$1')));
  return paths.filter((path) => patterns.some((pattern) => pattern.match(slashed(path))));
};

/** A path as an Antigravity rule names it: on Windows it drops the drive and turns backslashes forward, as Antigravity does to every path it checks. */
export const rulePath = (path: string, windows: boolean): string =>
  windows ? path.replace(/\\/g, '/').replace(/^[a-z]:/i, '') : path;

interface RecommendedRules {
  allow: string[];
  ask: string[];
  deny: string[];
}

const recommend = (inputs: UserConfigInputs): { wanted: RecommendedRules; heldByHook: string[] } => {
  const { home, checkout } = inputs;
  const platform = inputs.platform ?? process.platform;
  const windows = platform === 'win32';
  const writable = [...inputs.codeRoots, ...sandboxWritesOf(inputs.claudeHome)].map(resolvedPath);
  const work = unique([home, checkout, ...writable].map(resolvedPath));
  const userDenies = stringsOf(valueAt(inputs.claudeUser, 'permissions', 'deny'));
  const homeDenies = stringsOf(valueAt(inputs.claudeHome, 'permissions', 'deny'));
  const paths = outermost(work).flatMap((root) => [root, ...inputs.pathsUnder(root)]);
  // The home carries every deny it needs, and the user-level ones add to them. Its bare `**` rules cover its code folders
  // too, as Claude Code reads them; its other relative rules start from the home.
  const userBase = dirname(userSettingsPath());
  const blocked = (tools: string[]): { paths: string[]; held: string[] } => {
    const own = denyGlobs(homeDenies, { tools, base: home }).map((glob) =>
      glob.startsWith('**') || isAbsolute(glob) ? glob : join(home, glob)
    );
    const targets = unique([...denyGlobs(userDenies, { tools, base: userBase }), ...own]).map((glob) => ({
      glob,
      path: ruleTarget(glob, work, platform)
    }));
    const held = targets.filter(({ path }) => path === undefined).map(({ glob }) => glob);
    return {
      paths: [
        ...targets.flatMap(({ path }) => (path === undefined ? [] : [path])),
        ...heldPaths(held, work, paths, platform)
      ],
      held
    };
  };
  const reads = blocked(['Read']);
  const edits = blocked(EDIT_TOOLS);
  const domains = [
    ...stringsOf(valueAt(inputs.claudeUser, 'sandbox', 'network', 'allowedDomains')),
    ...stringsOf(valueAt(inputs.claudeHome, 'sandbox', 'network', 'allowedDomains'))
  ].map((domain) => domain.replace(/^\*\./, ''));
  const unread = outermost([
    resolvedPath(join(home, RUNTIME_DIR, 'secrets')),
    ...reads.paths
  ]);
  const unreadFolders = new Set(unread.map((path) => pathKey(path)));
  // The rules and the wiring stay unwritable to every program the sandbox runs, not just the file tools the hook sees.
  // A read deny already denies writing there.
  const unwritten = outermost([
    ...WIRING.map((name) => join(home, name)),
    ...edits.paths
  ]).filter((path) => !unreadFolders.has(pathKey(path)) && !insideOneOf(path, unreadFolders));
  // One rule holding a wildcard character breaks every shell command, so a path that has one (a `[slug]` folder) is
  // listed for the operator instead.
  const nameable = (path: string): boolean => !GLOB.test(path);
  const wanted = {
    deny: [
      ...unread.filter(nameable).map((path) => `read_file(${rulePath(path, windows)})`),
      ...unwritten.filter(nameable).map((path) => `write_file(${rulePath(path, windows)})`),
      // The home's own command denies stay with its hook: here they would reach every session on the machine.
      ...unique(shellPrefixes(userDenies)).map((prefix) => `command(${prefix})`)
    ],
    allow: [
      // TODO(windows): the sandbox hides the user profile, so bun and git's config may need reading there; unverified.
      ...[checkout, ...(windows ? [dirname(process.execPath), join(homedir(), '.gitconfig')] : [])]
        .filter(nameable)
        .map((path) => `read_file(${rulePath(path, windows)})`),
      ...outermost(writable).filter(nameable).map((path) => `write_file(${rulePath(path, windows)})`),
      ...unique(domains).map((domain) => `read_url(${domain})`)
    ],
    // Antigravity still asks when the policy hook can't run, or under a preset that runs MCP tools unasked. Its
    // server is named after the manifest's name or, loaded in place, the checkout's folder [build-plugins § name].
    ask: unique([pluginName(), basename(checkout)]).map((plugin) => `mcp(${plugin}_agent/${WIRING_WRITE})`)
  };
  return {
    wanted,
    heldByHook: unique([...reads.held, ...edits.held, ...[...unread, ...unwritten].filter((path) => !nameable(path))])
  };
};

/**
 * Every permission rule the note recommends for this home, whether or not the CLI settings hold it yet.
 */
export const recommendedRules = (inputs: UserConfigInputs): RecommendedRules => recommend(inputs).wanted;

export const buildUserConfig = (inputs: UserConfigInputs): UserConfig => {
  const { checkout } = inputs;
  const { wanted, heldByHook } = recommend(inputs);
  const missing = (list: 'allow' | 'ask' | 'deny'): string[] => {
    const have = new Set(stringsOf(valueAt(inputs.settings, 'permissions', list)));
    return wanted[list].filter((rule) => !have.has(rule));
  };
  const [missingDeny, missingAsk, missingAllow] = [missing('deny'), missing('ask'), missing('allow')];
  const permissions = {
    ...(missingAllow.length > 0 ? { allow: missingAllow } : {}),
    ...(missingAsk.length > 0 ? { ask: missingAsk } : {}),
    ...(missingDeny.length > 0 ? { deny: missingDeny } : {})
  };
  // Ours when absent, or when ours names another checkout; an operator's own status line or title is theirs.
  const cliPath = join(checkout, 'src', 'cli.ts');
  const ownWhereMissing = (key: 'statusLine' | 'title', own: StatusLineSetting): StatusLineSetting | undefined => {
    const current = valueAt(inputs.settings, key, 'command');
    return typeof current !== 'string' || (commandCliPath(current) !== undefined && current !== own.command)
      ? own
      : undefined;
  };
  const statusLine = ownWhereMissing('statusLine', statusLineSetting(cliPath));
  const title = ownWhereMissing('title', titleSetting(cliPath));
  return {
    manifest: !Array.isArray(valueAt(inputs.manifest, 'entries'))
      ? 'missing'
      : namesCheckout(entriesOf(inputs.manifest), checkout)
        ? 'current'
        : 'add-entry',
    settings: {
      ...(valueAt(inputs.settings, 'enableTerminalSandbox') === true ? {} : { enableTerminalSandbox: true }),
      ...(inputs.settings.showFeedbackSurvey === undefined ? { showFeedbackSurvey: false } : {}),
      ...(inputs.settings.verbosity === undefined ? { verbosity: 'high' } : {}),
      ...(Object.keys(permissions).length > 0 ? { permissions } : {}),
      ...(statusLine ? { statusLine } : {}),
      ...(title ? { title } : {})
    },
    heldByHook
  };
};

const note = (config: UserConfig, paths: { manifest: string; settings: string }, checkout: string): string => {
  const fence = (value: unknown): string[] => ['```json', JSON.stringify(value, null, 2), '```'];
  const manifestPart =
    config.manifest === 'current'
      ? [`**Plugin: loaded.** \`${paths.manifest}\` already names this checkout.`]
      : config.manifest === 'missing'
        ? [
            `**Plugin: not loaded yet.** Create \`${paths.manifest}\` with this, or add its \`entries\` to the file you have:`,
            '',
            ...fence({ entries: [{ path: checkout }] })
          ]
        : [
            `**Plugin: not loaded yet.** Add this entry to \`entries\` in \`${paths.manifest}\`:`,
            '',
            ...fence({ path: checkout })
          ];
  const settingsPart =
    Object.keys(config.settings).length === 0
      ? [`**Settings: current.** \`${paths.settings}\` already has every key below.`]
      : [
          `**Settings: missing keys.** Merge these into \`${paths.settings}\`; add each rule to the list of the same`,
          'name rather than replacing the list:',
          '',
          ...fence(config.settings)
        ];
  const hookPart =
    config.heldByHook.length === 0
      ? []
      : [
          '',
          'An Antigravity path rule can’t name these, since each holds a wildcard character. The files and folders a',
          'pattern matches today, in the home and where the agent works, are blocked above for every program. Links',
          'are not followed, and nothing inside a `.git` folder, a cache or installed packages is looked at. So those, a path listed',
          'here as it stands, and anything created since are guarded only by',
          'the agent’s policy hook, inside a home, until the upgrade writes this note again. For a file the home only',
          'forbids editing, that hook stops the agent’s file tools and not a shell command. In another project’s own',
          'folder, nothing guards them:',
          '',
          ...config.heldByHook.map((glob) => `- \`${glob}\``)
        ];
  const windowsPart =
    process.platform === 'win32'
      ? [
          '',
          'On Windows, Antigravity drops the drive letter from every path it checks, so these rules name paths without',
          'one, and a rule for `C:` covers the same path on every drive. Antigravity on Windows is unverified: no',
          'Windows machine has run this setup yet.'
        ]
      : [];
  return [
    '# Antigravity user settings',
    '',
    `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC by the plugin, which never edits`,
    'these files. The first loads the agent in Antigravity from this checkout, in every folder (outside an agent',
    'home it only tells the model its skills and tools don’t apply); the second keeps every Antigravity session on',
    'this machine sandboxed and away from your credentials, wherever it starts. Inside this home the agent’s own hook',
    'already refuses what the home denies; these rules hold for every program a command runs, and outside the home.',
    '',
    ...manifestPart,
    '',
    ...settingsPart,
    ...hookPart,
    ...windowsPart,
    ''
  ].join('\n');
};

/** Holds nothing of the operator's: a package's own `cacert.pem` is public, and blocking it breaks HTTPS for Python. */
const SKIPPED = new Set(['node_modules', 'site-packages', '.cache', '.git']);

/** The files and folders under a folder, no links, and nothing inside a dependency, cache or git folder. */
export const pathsUnder = (root: string): string[] => {
  const walk = (dir: string): string[] => {
    try {
      return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        return entry.isDirectory() ? [path, ...(SKIPPED.has(entry.name) ? [] : walk(path))] : entry.isFile() ? [path] : [];
      });
    } catch {
      return [];
    }
  };
  return root.split(sep).some((part) => SKIPPED.has(part)) ? [] : walk(root);
};

if (import.meta.main) {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const index = args.indexOf(`--${name}`);
    return index === -1 ? undefined : args[index + 1];
  };
  const homeArg = flag('home');
  if (!homeArg) {
    process.stderr.write(
      'usage: antigravity-user-config.ts --home <dir> [--plugin-root <dir>] [--manifest <file>] [--settings <file>] [--claude-settings <file>] [--out <file>]\n'
    );
    process.exit(2);
  }
  const home = resolvedPath(resolve(homeArg));
  const paths = {
    manifest: flag('manifest') ?? personalManifest(),
    settings: flag('settings') ?? cliSettings()
  };
  const claudeUser = readUserSettings(flag('claude-settings'));
  const checkout = resolvedPath(resolve(flag('plugin-root') ?? PLUGIN_SOURCE_ROOT));
  const homeSettings = readMergedSettings(home).merged;
  const config = buildUserConfig({
    home,
    checkout,
    manifest: readSettingsFile(paths.manifest),
    settings: readSettingsFile(paths.settings),
    claudeUser: claudeUser.settings,
    codeRoots: workRootsOf(home, homeSettings).map(resolvedPath),
    claudeHome: homeSettings,
    pathsUnder
  });
  const out = flag('out');
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, note(config, paths, checkout));
  }
  const { problem } = claudeUser;
  process.stdout.write(`${JSON.stringify({ ...config, notePath: out ?? null, ...(problem ? { problem } : {}) }, null, 2)}\n`);
}
