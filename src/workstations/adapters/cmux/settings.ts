import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { FOLDERS, isInitialized, SUBSCRIPTION_MARKER } from '@/config';
import { backupsOf } from '@/home/backups';
import { codexAccountOf } from '@/home/codex-account';
import { mergeSettings } from '@/home/settings-scope';
import { env } from '@/shared/env';
import { isRecord, valueAt } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { readText } from '@/shared/text';

const SETTINGS_FILES = ['ghostty', 'cmux'] as const;
type SettingsFile = (typeof SETTINGS_FILES)[number];

// What the Claude Code button runs. A home with its own subscription starts with the agent launcher, which falls
// back to plain claude in a folder without one, so one machine-wide button can run agent safely.
const LAUNCHERS = ['claude', 'agent'] as const;
type Launcher = (typeof LAUNCHERS)[number];

// A button for each other agent CLI, recommended only when that host is set up, after the Claude Code button.
export const HOST_ACTIONS = {
  codex: {
    type: 'command',
    command: 'codex',
    target: 'newTabInCurrentPane',
    title: 'OpenAI Codex',
    subtitle: 'Open OpenAI Codex in a new terminal tab',
    icon: { type: 'symbol', name: 'chevron.left.forwardslash.chevron.right' }
  },
  antigravity: {
    type: 'command',
    command: 'agy',
    target: 'newTabInCurrentPane',
    title: 'Antigravity',
    subtitle: 'Open Google Antigravity in a new terminal tab',
    icon: { type: 'symbol', name: 'a.circle.fill' }
  }
} as const;
/** What a host's button runs where an agent has its own account there; in a folder without one it starts the plain host. */
export const OWN_ACCOUNT_COMMANDS = { claude: 'agent', codex: 'agent --codex' } as const;
type HostButton = keyof typeof HOST_ACTIONS;
const HOST_BUTTONS = Object.keys(HOST_ACTIONS).filter((name): name is HostButton => name in HOST_ACTIONS);

interface SettingDifference {
  key: string;
  yours: string;
  ours: string;
}

// The user pastes `paste` and runs `command` themselves; the checker never writes.
interface SettingsReport {
  status: 'create' | 'broken' | 'missing' | 'ok';
  missing: string[];
  different: SettingDifference[];
  summary: string;
  report: string[];
  command: string;
  paste: string;
}

interface Setting {
  key: string;
  value: string;
  line: string;
}

type Found = { kind: 'none'; why: string } | { kind: 'broken'; why: string } | { kind: 'compared' };

/** The line heading what the guide adds to a Ghostty file, so the block can be found again. */
export const GHOSTTY_MARKER = "# From AgentLayer's recommended settings";

export const templatePath = (file: SettingsFile): string =>
  join(PLUGIN_SOURCE_ROOT, 'install', 'templates', file === 'ghostty' ? 'ghostty.config' : 'cmux.json');

// A path as a command shows it: ~/… when nothing needs quoting, else the full path in single quotes, as the guides do.
const showPath = (home: string, path: string): string =>
  /^[\w./@+-]+$/.test(path)
    ? path.startsWith(`${home}/`)
      ? `~${path.slice(home.length)}`
      : path
    : `'${path.replaceAll("'", "'\\''")}'`;

const differenceLines = (different: SettingDifference[]): string[] =>
  different.length
    ? [`Set differently, yours kept: ${different.map(({ key, yours, ours }) => `${key} (yours ${yours}, ours ${ours})`).join('; ')}.`]
    : [];

// The three outcomes every file shares: create it from the template, fix what can't be read, or add what's missing.
const reportFor = (
  found: Found,
  parts: {
    home: string;
    path: string;
    template: string;
    total: number;
    missing: string[];
    different: SettingDifference[];
    missingSteps: string[];
    afterMissing: string;
    command: string;
    paste: string;
  }
): SettingsReport => {
  const { home, path, template, total, missing, different } = parts;
  const shown = showPath(home, path);
  const base = {
    missing,
    different,
    summary: `${total - missing.length - different.length} of ${total} recommended settings already set · ${missing.length} missing · ${different.length} set differently`
  };
  if (found.kind === 'none') {
    return { ...base, status: 'create', report: [found.why], command: `mkdir -p ${showPath(home, dirname(path))} && pbpaste > ${shown}`, paste: template };
  }
  if (found.kind === 'broken') {
    return { status: 'broken', missing: [], different: [], summary: "the file can't be read", report: [found.why], command: '', paste: '' };
  }
  if (!missing.length) {
    return { ...base, status: 'ok', report: differenceLines(different), command: '', paste: '' };
  }
  return {
    ...base,
    status: 'missing',
    report: [`Missing from ${shown}: ${missing.join(', ')}.`, ...parts.missingSteps, ...differenceLines(different), parts.afterMissing],
    command: parts.command,
    paste: parts.paste
  };
};

// A keybind is one setting per key combination, so `keybind = cmd+t=new_tab` is keyed by `cmd+t`.
const ghosttySettings = (text: string): Setting[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const [name = '', ...rest] = line.split('=');
      const key = name.trim();
      const value = rest.join('=').trim();
      return key === 'keybind' ? { key: `keybind ${value.split('=')[0]?.trim() ?? value}`, value, line } : { key, value, line };
    });

const checkGhostty = (home: string): SettingsReport => {
  const templateText = readText(templatePath('ghostty'));
  const template = ghosttySettings(templateText);
  // Ghostty on a Mac reads both files, the Application Support one last, so its values win.
  const files = [join(home, '.config', 'ghostty', 'config'), join(home, 'Library', 'Application Support', 'com.mitchellh.ghostty', 'config')]
    .filter((path) => existsSync(path))
    .map((path) => ({ path, settings: ghosttySettings(readText(path)) }));
  const yours = new Map(files.flatMap(({ settings }) => settings.map((setting): [string, string] => [setting.key, setting.value])));
  const missing = template.filter(({ key }) => !yours.has(key));
  const path = files[0]?.path ?? join(home, '.config', 'ghostty', 'config');
  return reportFor(
    files.length ? { kind: 'compared' } : { kind: 'none', why: 'Ghostty has no settings file yet. The recommended one sets the font, the light and dark theme, splits and tabs, and a long scrollback.' },
    {
      home,
      path,
      template: templateText,
      total: template.length,
      missing: files.length ? missing.map(({ key }) => key) : template.map(({ key }) => key),
      different: template
        .filter(({ key, value }) => yours.has(key) && yours.get(key) !== value)
        .map(({ key, value }) => ({ key, yours: yours.get(key) ?? '', ours: value })),
      missingSteps: [],
      afterMissing: 'Then reload Ghostty with Cmd+Shift+comma.',
      command: `pbpaste >> ${showPath(home, path)}`,
      paste: `\n${GHOSTTY_MARKER}\n${missing.map(({ line }) => line).join('\n')}\n`
    }
  );
};

const parseJson = (text: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

const child = (parent: unknown, key: string): unknown => (isRecord(parent) ? parent[key] : undefined);

const entriesOf = (value: unknown): [string, unknown][] => (isRecord(value) ? Object.entries(value) : []);

const namesOf = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);

const stableJson = (value: unknown): string =>
  JSON.stringify(value, (_, inner: unknown) =>
    isRecord(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b))) : inner
  );

const shortValue = (value: unknown): string => {
  const command = child(value, 'command');
  return typeof command === 'string' ? command : stableJson(value);
};

const recordOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});

const tabBarOf = (settings: unknown): string[] => namesOf(child(child(child(settings, 'ui'), 'surfaceTabBar'), 'buttons'));

/** The template with each host's button added to the actions and placed right after the agent buttons before it. */
const withHosts = (
  template: Record<string, unknown>,
  hosts: readonly HostButton[],
  ownCodex: boolean
): Record<string, unknown> => {
  const added = HOST_BUTTONS.filter((name) => hosts.includes(name));
  const actions = added.map((name) => [
    name,
    name === 'codex' && ownCodex ? { ...HOST_ACTIONS.codex, command: OWN_ACCOUNT_COMMANDS.codex } : HOST_ACTIONS[name]
  ]);
  const buttons = tabBarOf(template);
  const at = buttons.indexOf('claude') + 1;
  const ui = recordOf(template.ui);
  return added.length === 0
    ? template
    : {
        ...template,
        actions: { ...recordOf(template.actions), ...Object.fromEntries(actions) },
        ui: {
          ...ui,
          surfaceTabBar: { ...recordOf(ui.surfaceTabBar), buttons: [...buttons.slice(0, at), ...added, ...buttons.slice(at)] }
        }
      };
};

/** Your tab bar with each recommended button it lacks put after the last of yours that comes before it in ours. */
const mergedTabBar = (yours: string[], ours: string[]): string[] =>
  ours.reduce((bar, name, index) => {
    if (bar.includes(name)) {
      return bar;
    }
    const before = ours.slice(0, index);
    const after = bar.findLastIndex((button) => before.includes(button)) + 1;
    return after === 0 ? [...bar, name] : [...bar.slice(0, after), name, ...bar.slice(after)];
  }, yours);

// Commands an earlier template recommended, which count as missing rather than as yours: the Manager button opened the
// native AgentLayer sidebar, which is gone.
const RETIRED_COMMANDS: Readonly<Record<string, readonly string[]>> = { manager: ['cmux right-sidebar set custom agentlayer && exit'] };

const checkCmux = (
  home: string,
  applications: string,
  launcher: Launcher,
  hosts: readonly HostButton[],
  backups: string | undefined,
  ownCodex: boolean
): SettingsReport => {
  const path = join(home, '.config', 'cmux', 'cmux.json');
  const shipped = readText(templatePath('cmux'));
  const text = existsSync(path) ? readText(path) : null;
  const yours = text === null ? {} : parseJson(text);
  // The file is the machine's, so a button another agent's account needs stays right in a home without one.
  const ownCodexButton = ownCodex || valueAt(yours, 'actions', 'codex', 'command') === OWN_ACCOUNT_COMMANDS.codex;
  const template = withHosts(
    mergeSettings(parseJson(shipped) ?? {}, { actions: { claude: { command: launcher } } }),
    hosts,
    ownCodexButton
  );
  const templateText = launcher === 'claude' && hosts.length === 0 ? shipped : `${JSON.stringify(template, null, 2)}\n`;
  const yourButtons = tabBarOf(yours);
  const tabBar = mergedTabBar(yourButtons, tabBarOf(template));
  const computerUse = child(child(template, 'computerUse'), 'enabled');

  const checks = [
    ...entriesOf(child(template, 'actions')).map(([name, ours]) => ({
      key: `${name} button`,
      ours,
      yours: [child(child(yours, 'actions'), name)].find(
        (action) => !RETIRED_COMMANDS[name]?.includes(String(child(action, 'command')))
      ),
      fragment: { actions: { [name]: ours } }
    })),
    // The tab bar merges as one list: yours, with each of ours it lacks in its place.
    ...tabBarOf(template).map((name) => ({
      key: `${name} in the tab bar`,
      ours: true,
      yours: yourButtons.includes(name) ? true : undefined,
      fragment: { ui: { surfaceTabBar: { buttons: tabBar } } }
    })),
    ...entriesOf(child(child(template, 'shortcuts'), 'bindings')).map(([name, ours]) => ({
      key: `${name} shortcut`,
      ours,
      // cmux writes null for a shortcut left at its default, so null counts as missing.
      yours: child(child(child(yours, 'shortcuts'), 'bindings'), name) ?? undefined,
      fragment: { shortcuts: { bindings: { [name]: ours } } }
    })),
    { key: 'computer use', ours: computerUse, yours: child(child(yours, 'computerUse'), 'enabled'), fragment: { computerUse: { enabled: computerUse } } }
  ];
  const missing = checks.filter((check) => check.yours === undefined);
  const shown = showPath(home, path);
  const backUp = backups
    ? `mkdir -p ${showPath(home, backups)} && cp ${shown} ${showPath(home, backups)}/cmux-$(date +%Y%m%d-%H%M%S).json`
    : `cp ${shown} ${shown}.bak-$(date +%Y%m%d)`;
  const editor = [applications, join(home, 'Applications')].some((folder) => existsSync(join(folder, 'CotEditor.app')));
  const found: Found =
    text === null
      ? {
          kind: 'none',
          why: `cmux has no settings file yet. The recommended one adds a Claude Code button${hosts.map((name) => `, an ${HOST_ACTIONS[name].title} button`).join('')} and a Sessions button that opens the cmux Manager, plus a few shortcuts.`
        }
      : yours === null
        ? { kind: 'broken', why: `${shown} isn't valid JSON, so cmux ignores it. Fix it first, then check again.` }
        : { kind: 'compared' };
  return reportFor(found, {
    home,
    path,
    template: templateText,
    total: checks.length,
    missing: found.kind === 'compared' ? missing.map(({ key }) => key) : checks.map(({ key }) => key),
    different: checks
      .filter((check) => check.yours !== undefined && stableJson(check.yours) !== stableJson(check.ours))
      .map(({ key, yours: mine, ours }) => ({ key, yours: shortValue(mine), ours: shortValue(ours) })),
    missingSteps: [
      `Back the file up, open it in ${editor ? 'CotEditor' : 'a plain-text editor such as CotEditor (TextEdit can break JSON)'}, and merge in the fragment to paste: it holds only what is missing, and its tab bar line is your buttons plus ours.`
    ],
    afterMissing: 'Then reload from a cmux tab with: cmux reload-config',
    command: `${backUp}${editor ? ` && open -a CotEditor ${shown}` : ''}`,
    paste: `${JSON.stringify(
      missing.reduce<Record<string, unknown>>((merged, check) => mergeSettings(merged, check.fragment), {}),
      null,
      2
    )}\n`
  });
};

/**
 * Read-only: compares a Mac's settings with `install/templates/`, and never writes either file. The command it hands
 * over backs cmux's file up into `backups`, or beside the file when no home is known, as in the setup guide.
 */
export const checkSettings = (
  file: SettingsFile,
  home = homedir(),
  applications = '/Applications',
  launcher: Launcher = 'claude',
  hosts: readonly HostButton[] = [],
  backups?: string,
  ownCodex = false
): SettingsReport =>
  file === 'ghostty' ? checkGhostty(home) : checkCmux(home, applications, launcher, hosts, backups, ownCodex);

const isLauncher = (value: string | undefined): value is Launcher => LAUNCHERS.some((launcher) => launcher === value);

const isHostButton = (value: string): value is HostButton => HOST_BUTTONS.some((name) => name === value);

const isSettingsFile = (value: string | undefined): value is SettingsFile => SETTINGS_FILES.some((file) => file === value);

/**
 * `workstations cmux settings --file=<ghostty|cmux> [--launcher=<claude|agent>] [--host=<codex,antigravity>] [--json]`. Without
 * --json, exits 3 unless the file is complete. The launcher defaults to agent in a session started with it.
 */
export const runSettingsCommand = (file: string | undefined, json: boolean, launcher?: string, host?: string): number => {
  const hosts = (host ?? '').split(',').filter(Boolean);
  if (!isSettingsFile(file) || !hosts.every(isHostButton)) {
    console.error(`Usage: workstations cmux settings --file=<${SETTINGS_FILES.join('|')}> [--host=<${HOST_BUTTONS.join(',')}>] [--json]`);
    return 1;
  }
  const report = checkSettings(
    file,
    homedir(),
    '/Applications',
    isLauncher(launcher) ? launcher : env(SUBSCRIPTION_MARKER) ? 'agent' : 'claude',
    hosts.filter(isHostButton),
    isInitialized() ? backupsOf(FOLDERS.HOME) : undefined,
    isInitialized() && codexAccountOf(FOLDERS.HOME) !== undefined
  );
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  console.log([report.summary, ...report.report, ...(report.command ? ['', report.command] : [])].join('\n'));
  if (report.paste) {
    console.log(`\nTo paste:\n${report.paste}`);
  }
  return report.status === 'ok' ? 0 : 3;
};
