#!/usr/bin/env bun
/**
 * The part of a home that no template merge reaches, reconciled by init and on every upgrade: its Claude settings
 * (`claude-baseline.ts`), its `.gitignore`, and the plugin recorded in the data dir's `version.json`, which is how a home
 * tells this agent's data dir from a sibling's.
 *
 * `--write` writes them, through `run_upgrade`'s `baseline`, since a sandboxed shell can't write `.claude/`; without it, a
 * dry run. Idempotent, and a home settings file that doesn't parse stops it. Prints one line of JSON: `changes`, what it
 * did or would do, and `manual`, what only the operator can fix, both as lines to show them; `written`; and after a write
 * `restore`.
 *
 * Usage: home-baseline.ts --home <dir> [--write]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { reconcileHomeGitignore } from '../../../src/home/gitignore';
import { readUserSettings, userSettingsPath } from '../../../src/home/settings-scope';
import { operatorCodexDir } from '../../../src/hosts/plugin-roots';
import { isRecord } from '../../../src/shared/json-block';
import { PLUGIN_SOURCE_ROOT, dataDirOf, pluginName, recordedPlugin } from '../../../src/shared/naming';
import { writeFileAtomic } from '../../../src/shared/utils';
import { codexMarketplaceOf } from '../../../src/upgrade/plugin-copy';
import { describeChanges, describeManual } from './baseline-changes';
import { applyBaseline, baselineGap, homeFiles } from './claude-baseline';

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
if (codexMarketplaceOf(PLUGIN_SOURCE_ROOT, operatorCodexDir())) {
  throw new Error(
    `${PLUGIN_SOURCE_ROOT} is Codex's own copy, which it deletes at the next update: run skills/init/scripts/codex-connect.ts there, which does this from a folder that stays. Nothing was written.`
  );
}
const write = args.includes('--write');

const versionFile = join(dataDirOf(home), 'version.json');
const owner = recordedPlugin(dataDirOf(home));
if (owner !== undefined && owner !== pluginName()) {
  throw new Error(`${home} is another agent's home: its ${versionFile} records ${owner}. Nothing was written.`);
}

/** The home's `version.json` as an object; undefined when it isn't one. */
const versionRecord = (): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(versionFile, 'utf-8'));
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};
const record = versionRecord();
// Init and upgrade run this in a home they checked, so a record with no plugin is this agent's. Written first, whatever
// the settings hold: without it every tool refuses this home, the repairing ones included.
const unrecorded = record !== undefined && owner === undefined;
if (write && unrecorded) {
  writeFileAtomic(versionFile, `${JSON.stringify({ ...record, plugin: pluginName() }, null, 2)}\n`);
}

const files = homeFiles(home);
const gap = baselineGap(home, files);
// Before the `.gitignore`: they are the write most likely to fail, and a failed run leaves that as it was.
const applied = write ? applyBaseline(home, files, gap) : { written: [] };
const gitignore = reconcileHomeGitignore(home, join(PLUGIN_SOURCE_ROOT, 'templates', '.gitignore'), write);

const { settings: user, problem } = readUserSettings();
console.log(
  JSON.stringify({
    changes: [
      ...(unrecorded ? [`Records ${pluginName()} as this home's plugin in ${versionFile}.`] : []),
      ...describeChanges(gap, user, gitignore)
    ],
    manual: [
      ...(existsSync(versionFile) && record === undefined
        ? [`${versionFile} doesn't parse. Restore it from this home's history.`]
        : []),
      ...describeManual(userSettingsPath(), user, problem)
    ],
    ...applied
  })
);
