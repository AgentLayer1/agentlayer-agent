#!/usr/bin/env bun
/**
 * Readies the folder agents run the plugin from where Codex has it (the clone, or the fixed copy of what Codex fetched),
 * and connects an agent's folder to it, from the operator's own terminal. The setup guide runs it in two steps; the
 * skills hand it over where an agent has no tools to do it with. Safe to run twice.
 *
 * Usage: codex-connect.ts [--home <dir>] [--switch]
 *   --home connects that folder too; --switch moves the copy here from the marketplace it came from
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { operatorCodexDir } from '../../../src/hosts/plugin-roots';
import { PLUGIN_SOURCE_ROOT } from '../../../src/shared/naming';
import { installDeps, packagesReady } from '../../../src/upgrade/deps';
import { codexMarketplaceOf, refreshPluginCopy, sourceIn } from '../../../src/upgrade/plugin-copy';

// The operator reads this in their own terminal, so a failure is its one line and not a page of source.
process.on('uncaughtException', (err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});

const args = process.argv.slice(2);
const at = args.indexOf('--home');
const home = at === -1 ? undefined : resolve(args[at + 1] ?? '');
if (at !== -1 && (!args[at + 1] || !existsSync(home ?? ''))) {
  process.stderr.write('usage: codex-connect.ts [--home <dir>] [--switch]\n');
  process.exit(2);
}

const DOWNLOADS = 'Getting the plugin ready. The first time it downloads about 300 MB, which can take a few minutes.';

const withPackages = async (root: string): Promise<string> => {
  if (packagesReady(root)) {
    return root;
  }
  console.log(DOWNLOADS);
  const installed = await installDeps(root);
  if (!installed.ok) {
    throw new Error(`The plugin's packages didn't install in ${root}. ${installed.message} ${installed.stderr.trim()}`);
  }
  return root;
};

const copied = async (codexDir: string): Promise<string> => {
  console.log(DOWNLOADS);
  const copy = await refreshPluginCopy({ source: PLUGIN_SOURCE_ROOT, codexDir, isSwitch: args.includes('--switch') });
  if (!copy.ok) {
    throw new Error(copy.message);
  }
  console.log(copy.message);
  return copy.dir;
};

const codexDir = operatorCodexDir();
const source = sourceIn(codexDir);
// Started from Codex's own folder, which the next update deletes, it goes on from the one that stays.
const isFromCodex = codexMarketplaceOf(PLUGIN_SOURCE_ROOT, codexDir) !== undefined;
const root =
  isFromCodex && source.kind !== 'clone'
    ? await copied(codexDir)
    : await withPackages(isFromCodex && source.kind === 'clone' ? source.dir : PLUGIN_SOURCE_ROOT);

if (home) {
  ['home-baseline.ts', 'codex-setup.ts'].forEach((script) => {
    const { status } = spawnSync(
      process.execPath,
      [join(root, 'skills', 'init', 'scripts', script), '--home', home, '--write'],
      { stdio: ['ignore', 'inherit', 'inherit'] }
    );
    if (status !== 0) {
      process.exit(status ?? 1);
    }
  });
  console.log(`${home} is connected to Codex, from ${root}.`);
}
