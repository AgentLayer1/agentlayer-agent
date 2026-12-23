/**
 * The Claude settings every home carries itself, read from init's settings playbook: what a home still lacks of them,
 * and the one way to write that. Only the home's own two files decide: the user-level settings add to a home and never
 * stand in for part of it, so a home is as protected on a machine with none.
 */
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { backupsOf, newBackup } from '../../../src/home/backups';
import { mergeSettings, readMergedSettings, userSettingsPath } from '../../../src/home/settings-scope';
import { isRecord, stringsOf, valueAt } from '../../../src/shared/json-block';
import { CLI_FILE, PLUGIN_SOURCE_ROOT, pluginName, resolveEnv } from '../../../src/shared/naming';
import { expandTilde, isInside, resolvedPath } from '../../../src/shared/paths';
import { migrateGrant, migrateGrants } from '../../../src/shared/retired-skills';
import { writeFileAtomic } from '../../../src/shared/utils';
import { claudeStatusLine, commandCliPath } from '../../../src/statusline/setting';
import { fencedJsonAfter } from './fenced-json';

type Json = Record<string, unknown>;

const SHARED_FILE = 'settings.json';
const LOCAL_FILE = 'settings.local.json';
/** The local file first, since its values win. */
const FILES = [LOCAL_FILE, SHARED_FILE] as const;
type SettingsFile = (typeof FILES)[number];

const HAIKU = 'ANTHROPIC_DEFAULT_HAIKU_MODEL';
/** Haiku-tier values earlier releases wrote, which are the plugin's to replace. */
const RETIRED_HAIKU: unknown[] = ['claude-sonnet-4-6', 'claude-sonnet-5-5'];
/** An earlier release's default that also hides `/design`, artifacts and Remote Control. */
export const TRAFFIC_KILL = 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC';

const LISTS = ['allow', 'ask', 'deny'] as const;
type List = (typeof LISTS)[number];

const OS_TAILS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: '`macos`:',
  linux: '`linux` / `wsl`:',
  win32: '`windows` (Git Bash'
};

interface Baseline extends Record<List, string[]> {
  /** Set wherever the home has no value of its own. */
  values: Json;
  /** The whole sandbox, for a home that hasn't decided whether it runs one. */
  sandbox: Json;
  /** The part of the sandbox every home needs, whatever it decided. */
  sandboxAlways: Json;
}

const readBaseline = (): Baseline => {
  const playbook = readFileSync(
    join(PLUGIN_SOURCE_ROOT, 'skills', 'init', 'references', 'playbooks', 'settings.md'),
    'utf-8'
  );
  const block = <T>(anchor: string): T => fencedJsonAfter<T>(playbook, anchor);
  const tail = OS_TAILS[process.platform];
  return {
    values: block('Baseline values'),
    allow: block('Baseline `permissions.allow`'),
    ask: block('Baseline `permissions.ask`'),
    deny: [...block<string[]>('Cross-platform core (always written)'), ...(tail ? block<string[]>(tail) : [])],
    sandbox: block('Baseline `sandbox` block'),
    sandboxAlways: block('Sandbox part every home needs')
  };
};

/** What a list entry is known by: a credentials entry by its path, any other as it stands. */
const keyOf = (entry: unknown): unknown => (isRecord(entry) ? entry.path : entry);

/** The part of `wanted` that `present` lacks: list entries it doesn't hold, values it doesn't set, nothing empty. */
const absentFrom = (present: unknown, wanted: Json): Json =>
  Object.fromEntries(
    Object.entries(wanted).flatMap(([key, value]): [string, unknown][] => {
      const current = valueAt(present, key);
      if (Array.isArray(value)) {
        const held = new Set((Array.isArray(current) ? current : []).map(keyOf));
        const missing = value.filter((entry) => !held.has(keyOf(entry)));
        return missing.length > 0 ? [[key, missing]] : [];
      }
      if (isRecord(value)) {
        const inner = absentFrom(current, value);
        return Object.keys(inner).length > 0 ? [[key, inner]] : [];
      }
      return current === undefined ? [[key, value]] : [];
    })
  );

/**
 * The sandbox a home should have. One that switched its sandbox off keeps it off, and one that runs its own gets no host
 * back that it left out. Native Windows has no sandbox, and switching one on there would stop Claude Code starting.
 */
const sandboxWanted = (enabled: unknown, { sandbox, sandboxAlways }: Baseline): Json => {
  if (process.platform === 'win32' || enabled === false) {
    return sandboxAlways;
  }
  const { network: _network, ...switches } = sandbox;
  return mergeSettings(enabled === undefined ? sandbox : switches, sandboxAlways);
};

/** The plan-mode folder beside the home's reports; none when they live outside it, where Claude Code ignores the key. */
const plansDirectory = (home: string, settings: Json): Json => {
  // Init writes the folder into the settings after the tool server read its environment.
  const written = valueAt(settings, 'env', 'AGENT_REPORTS');
  const configured = typeof written === 'string' && written ? written : resolveEnv('AGENT_REPORTS');
  const reports = configured ? resolve(expandTilde(configured)) : join(home, 'reports');
  return isInside(reports, home)
    ? { plansDirectory: `./${relative(home, join(reports, 'plans')).split(sep).join('/')}` }
    : {};
};

/** The home's two settings files, by name. */
type Files = Record<SettingsFile, Json>;

/**
 * Refuses a list or an object the baseline adds to that the file holds as something else, which Claude Code refuses too:
 * filling it would replace what the operator wrote there.
 */
const checkShape = (file: SettingsFile, held: Json, wanted: Json, under: string[] = []): void =>
  Object.entries(wanted).forEach(([key, value]) => {
    const current = held[key];
    const isList = Array.isArray(value);
    if (current === undefined || (!isList && !isRecord(value))) {
      return;
    }
    if (isList ? !Array.isArray(current) : !isRecord(current)) {
      const name = [...under, key].join('.');
      throw new Error(`.claude/${file}: "${name}" must be ${isList ? 'a list' : 'an object'}; fix it and run this again`);
    }
    if (isRecord(value) && isRecord(current)) {
      checkShape(file, current, value, [...under, key]);
    }
  });

/**
 * A home's settings files as they stand; throws on one that doesn't parse. The three files must be three: a link from
 * the home to the operator's own settings would have the baseline written there, for every project on the machine.
 */
export const homeFiles = (home: string, userPath: string = userSettingsPath()): Files => {
  if (resolvedPath(home) === resolvedPath(homedir())) {
    throw new Error(`${home} is your user folder, whose .claude settings apply to every project; an agent needs a folder of its own`);
  }
  // One path twice is a home that is its own `CLAUDE_CONFIG_DIR`, whose file is nobody else's; a link above its
  // `.claude` folder is only another way to the same home.
  const throughLinks = (path: string): string =>
    join(resolvedPath(dirname(dirname(path))), basename(dirname(path)), basename(path));
  const paths = [
    ...new Set([...FILES.map((name) => join(home, '.claude', name)), resolve(userPath)].map(throughLinks))
  ];
  if (new Set(paths.map(resolvedPath)).size < paths.length) {
    throw new Error(`these must be separate files, and a link makes two of them one: ${paths.join(', ')}`);
  }
  const { shared, local } = readMergedSettings(home);
  return { [SHARED_FILE]: shared, [LOCAL_FILE]: local };
};

interface BaselineGap {
  /** `env` keys earlier releases wrote, deleted from the file named. */
  remove: { file: SettingsFile; env: string }[];
  /** Grants that name a retired skill or tool, with what each becomes. */
  retiredGrants: { file: SettingsFile; list: List; entry: string; replacement: string[] }[];
  /** What `settings.json` gains after that: lists union, and every value is one the home doesn't set. */
  fill: Json;
  /** The agent's status line, where the home has none or its own names another checkout; null when there is nothing to set. */
  statusLine: { file: SettingsFile; value: Json } | null;
}

const isRetiredEnv = ([key, value]: [string, unknown]): boolean =>
  key === TRAFFIC_KILL || (key === HAIKU && RETIRED_HAIKU.includes(value));

const retiredGrantsIn = (settings: Json, list: List): { entry: string; replacement: string[] }[] =>
  stringsOf(valueAt(settings, 'permissions', list)).flatMap((entry) => {
    const replacement = migrateGrant(entry, pluginName());
    return replacement ? [{ entry, replacement }] : [];
  });

/** The settings with every retired key gone and every retired grant renamed where it stands. */
const withoutRetired = (settings: Json): Json => {
  const { env, permissions } = settings;
  const renamed = LISTS.filter((list) => retiredGrantsIn(settings, list).length > 0).map((list) => [
    list,
    migrateGrants(stringsOf(valueAt(permissions, list)), pluginName())
  ]);
  return {
    ...settings,
    ...(isRecord(env) ? { env: Object.fromEntries(Object.entries(env).filter((entry) => !isRetiredEnv(entry))) } : {}),
    ...(isRecord(permissions) ? { permissions: { ...permissions, ...Object.fromEntries(renamed) } } : {})
  };
};

/** Goes in the local file, since the command names this machine's checkout. An operator's own line is kept. */
const statusLineGap = (files: Files): BaselineGap['statusLine'] => {
  const own = { ...claudeStatusLine(join(PLUGIN_SOURCE_ROOT, CLI_FILE)) };
  const file = FILES.find((name) => files[name].statusLine !== undefined);
  if (!file) {
    return { file: LOCAL_FILE, value: own };
  }
  const current = files[file].statusLine;
  const command = valueAt(current, 'command');
  const ours = isRecord(current) && typeof command === 'string' && commandCliPath(command) !== undefined;
  return ours && Object.entries(own).some(([key, value]) => current[key] !== value)
    ? { file, value: { ...current, ...own } }
    : null;
};

/** What the home lacks of the baseline; throws on a file that holds the wrong kind of value where it would add some. */
export const baselineGap = (home: string, files: Files): BaselineGap => {
  const baseline = readBaseline();
  const { allow, ask, deny } = baseline;
  const shape = {
    ...baseline.values,
    permissions: { allow, ask, deny },
    sandbox: mergeSettings(baseline.sandbox, baseline.sandboxAlways)
  };
  FILES.forEach((file) => checkShape(file, files[file], shape));
  const kept = mergeSettings(withoutRetired(files[SHARED_FILE]), withoutRetired(files[LOCAL_FILE]));
  const undecided = (list: List, ...decidedIn: List[]): string[] => {
    const decided = new Set(decidedIn.flatMap((held) => stringsOf(valueAt(kept, 'permissions', held))));
    return baseline[list].filter((entry) => !decided.has(entry));
  };
  const { modelSettings, ...values } = baseline.values;
  return {
    remove: FILES.flatMap((file) =>
      Object.entries(isRecord(files[file].env) ? files[file].env : {})
        .filter(isRetiredEnv)
        .map(([env]) => ({ file, env }))
    ),
    retiredGrants: FILES.flatMap((file) =>
      LISTS.flatMap((list) => retiredGrantsIn(files[file], list).map((grant) => ({ file, list, ...grant })))
    ),
    fill: absentFrom(kept, {
      ...values,
      // A window for every model is the operator's answer for each of them.
      ...(kept.autoCompactWindow === undefined ? { modelSettings } : {}),
      ...plansDirectory(home, kept),
      permissions: {
        allow: undecided('allow', ...LISTS),
        // An ask outlives a move to `allow`: it is the one gate auto mode can't approve past.
        ask: undecided('ask', 'ask', 'deny'),
        deny: undecided('deny', ...LISTS)
      },
      sandbox: sandboxWanted(valueAt(kept, 'sandbox', 'enabled'), baseline)
    }),
    statusLine: statusLineGap(files)
  };
};

interface Applied {
  /** The settings files rewritten, relative to the home; none when it lacked nothing. */
  written: string[];
  /** The folder holding both files as they were before the first write. */
  backup: string | null;
}

/** The upgrade's own backup folder when it named one of this home's, wherever links lead, else the folder of them all. */
const backupParent = (home: string, named: string | undefined): string => {
  const folder = named && resolve(named);
  return folder && existsSync(folder) && isInside(resolvedPath(folder), resolvedPath(backupsOf(home)))
    ? folder
    : backupsOf(home);
};

/**
 * Closes a home's gap in its two settings files, keeping every value and entry of the operator's. Both are backed up
 * first, in a folder of their own inside `into` when that is one of the home's backup folders, and a second run writes
 * nothing. It writes `.claude/`, which a sandboxed shell can't.
 */
export const applyBaseline = (home: string, files: Files, { fill, statusLine }: BaselineGap, into?: string): Applied => {
  const after = (file: SettingsFile): Json => ({
    ...mergeSettings(withoutRetired(files[file]), file === SHARED_FILE ? fill : {}),
    ...(statusLine?.file === file ? { statusLine: statusLine.value } : {})
  });
  const changed = FILES.map((name) => ({ name, settings: after(name) })).filter(
    ({ name, settings }) => !isDeepStrictEqual(settings, files[name])
  );
  if (changed.length === 0) {
    return { written: [], backup: null };
  }
  const pathOf = (name: string): string => join(home, '.claude', name);
  const backup = newBackup(backupParent(home, into), 'baseline');
  FILES.filter((name) => existsSync(pathOf(name))).forEach((name) => copyFileSync(pathOf(name), join(backup, name)));
  changed.forEach(({ name, settings }) => writeFileAtomic(pathOf(name), `${JSON.stringify(settings, null, 2)}\n`));
  return { written: changed.map(({ name }) => join('.claude', name)), backup };
};
