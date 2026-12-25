#!/usr/bin/env bun
/**
 * The part of a home that no template merge reaches, reconciled by init and on every upgrade: its `.gitignore`
 * (against `templates/.gitignore`), its Claude settings (`claude-baseline.ts`: the baseline, the status line, and what
 * older releases left behind), and the plugin recorded in the data dir's `version.json`, which is how a home tells this
 * agent's data dir from a sibling's.
 *
 * `--write` writes all three, through `run_upgrade`'s `baseline`, since a sandboxed shell can't write `.claude/`; without
 * it, a dry run. A settings file of the home's that doesn't parse stops the run with only the plugin recorded.
 * Idempotent. Prints a single-line JSON report.
 *
 * Usage: home-baseline.ts --home <dir> [--claude-dir <dir>] [--write [--backup <folder of .state/updates/>]]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { reconcileHomeGitignore } from '../../../src/home/gitignore';
import { readUserSettings } from '../../../src/home/settings-scope';
import { isRecord, stringsOf, valueAt } from '../../../src/shared/json-block';
import { PLUGIN_SOURCE_ROOT, dataDirOf, pluginName, recordedPlugin } from '../../../src/shared/naming';
import { writeFileAtomic } from '../../../src/shared/utils';
import { applyBaseline, baselineGap, homeFiles, TRAFFIC_KILL } from './claude-baseline';

// The operator reads this in their own terminal, so a failure is its one line and not a page of source.
process.on('uncaughtException', (err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const homeFlag = flag('home');
if (!homeFlag) {
  process.stderr.write('usage: home-baseline.ts --home <dir> [--write]\n');
  process.exit(2);
}
const home = resolve(homeFlag);
const claudeDir = flag('claude-dir');
const PLUGIN = pluginName();
const write = args.includes('--write');

type Identity =
  | { state: 'current' | 'missing' | 'stamped' | 'no-baseline' | 'unreadable' }
  | { state: 'mismatch'; recorded: string };

const versionFile = join(dataDirOf(home), 'version.json');

/** The home's `version.json` as an object; undefined when it isn't one. */
const versionRecord = (): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(versionFile, 'utf-8'));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const identityOf = (): Identity => {
  if (!existsSync(versionFile)) {
    return { state: 'no-baseline' };
  }
  if (!versionRecord()) {
    return { state: 'unreadable' };
  }
  const recorded = recordedPlugin(dataDirOf(home));
  if (recorded === undefined) {
    return { state: 'missing' };
  }
  return recorded === PLUGIN ? { state: 'current' } : { state: 'mismatch', recorded };
};

// Init and upgrade run this in a home they checked, so an unrecorded `.state` is this agent's with its record dropped.
const stampPlugin = (): Identity => {
  const { plugin: _dropped, ...rest } = versionRecord() ?? {};
  writeFileAtomic(versionFile, `${JSON.stringify({ plugin: PLUGIN, ...rest }, null, 2)}\n`);
  return { state: 'stamped' };
};

const found = identityOf();
// A home recorded for another plugin is never written: that would hand its data dir to this agent.
const writes = write && found.state !== 'mismatch';
// First, and whatever the settings hold: without the record every tool refuses this home, the repairing ones included.
const identity = writes && found.state === 'missing' ? stampPlugin() : found;

const userPath = claudeDir && join(claudeDir, 'settings.json');
const files = homeFiles(home, userPath);
const gap = baselineGap(home, files);
// Before the `.gitignore`: they are the write most likely to fail, and a failed run leaves that as it was.
const applied = writes ? applyBaseline(home, files, gap, flag('backup')) : { written: [] };

const { settings: userSettings, problem: userProblem } = readUserSettings(userPath);
const deniesOf = (settings: unknown): string[] => stringsOf(valueAt(settings, 'permissions', 'deny'));
const userDenies = new Set(deniesOf(userSettings));

interface Override {
  key: string;
  user: unknown;
  home: unknown;
}

/** The single values the home now sets that the operator's user settings set otherwise; the home's win in it. */
const overridesOf = (fill: unknown, user: unknown, path: string[] = []): Override[] =>
  Object.entries(isRecord(fill) ? fill : {}).flatMap(([key, value]) => {
    const held = valueAt(user, key);
    if (isRecord(value)) {
      return overridesOf(value, held, [...path, key]);
    }
    return Array.isArray(value) || held === undefined || held === value
      ? []
      : [{ key: [...path, key].join('.'), user: held, home: value }];
  });

// One window for every model at user level, against the home's own per model: different keys for the same thing.
const userWindow = userSettings.autoCompactWindow;
const windowOverride: Override[] =
  gap.fill.modelSettings !== undefined && userWindow !== undefined
    ? [{ key: 'autoCompactWindow', user: userWindow, home: gap.fill.modelSettings }]
    : [];

console.log(
  JSON.stringify({
    gitignore: reconcileHomeGitignore(home, join(PLUGIN_SOURCE_ROOT, 'templates', '.gitignore'), writes),
    identity,
    settings: {
      ...gap,
      ...applied,
      /** Denies the operator's user settings don't have: the ones that change what this home may do here. */
      newDenies: deniesOf(gap.fill).filter((entry) => !userDenies.has(entry)),
      overrides: [...overridesOf(gap.fill, userSettings), ...windowOverride],
      /** Why the user settings couldn't be read, when they couldn't: nothing above was compared with them. */
      userProblem: userProblem ?? null,
      userTrafficKill: valueAt(userSettings, 'env', TRAFFIC_KILL) !== undefined
    }
  })
);
