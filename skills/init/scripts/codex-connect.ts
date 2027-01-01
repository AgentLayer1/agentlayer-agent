#!/usr/bin/env bun
/**
 * Connects an agent's folder to Codex from the operator's own terminal, for one where the agent has no tools to do it
 * with: a folder Codex never worked in, or a home from before the fixed copy. Started from wherever its skill was loaded,
 * it finds the folder agents run from (the fixed copy for a marketplace, the clone for a local one), readies it, and runs
 * its `home-baseline.ts` and `codex-setup.ts`. Safe to run twice.
 *
 * Usage: codex-connect.ts --home <dir>
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { codexPluginCache, localPluginPath } from '../../../src/hosts/plugin-roots';
import { valueAt } from '../../../src/shared/json-block';
import { PLUGIN_SOURCE_ROOT, pluginName } from '../../../src/shared/naming';
import { readTextIfExists } from '../../../src/shared/text';
import { installDeps, packagesReady } from '../../../src/upgrade/deps';
import { codexMarketplaceOf, refreshPluginCopy } from '../../../src/upgrade/plugin-copy';

// The operator reads this in their own terminal, so a failure is its one line and not a page of source.
process.on('uncaughtException', (err) => {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
});

const at = process.argv.indexOf('--home');
const home = at === -1 ? undefined : process.argv[at + 1];
if (!home || !existsSync(home)) {
  process.stderr.write('usage: codex-connect.ts --home <dir>\n');
  process.exit(2);
}

const codexDir = resolve(codexPluginCache(), '..', '..');
const marketplace = codexMarketplaceOf(PLUGIN_SOURCE_ROOT, codexPluginCache());

const clone = (name: string): string | undefined => {
  const source = valueAt(Bun.TOML.parse(readTextIfExists(join(codexDir, 'config.toml'))), 'marketplaces', name);
  const folder = valueAt(source, 'source');
  return valueAt(source, 'source_type') === 'local' && typeof folder === 'string'
    ? (localPluginPath(folder, pluginName()) ?? folder)
    : undefined;
};

const ownRoot = async (root: string): Promise<string> => {
  const installed = packagesReady(root) ? undefined : await installDeps(root);
  if (installed && !installed.ok) {
    throw new Error(`The plugin's packages didn't install in ${root}. ${installed.message} ${installed.stderr.trim()}`);
  }
  return root;
};

const copied = async (): Promise<string> => {
  const copy = await refreshPluginCopy({ source: PLUGIN_SOURCE_ROOT, codexDir });
  if (!copy.ok) {
    throw new Error(copy.message);
  }
  return copy.dir;
};

const local = marketplace ? clone(marketplace) : PLUGIN_SOURCE_ROOT;
console.log("Getting the plugin ready. The first time it downloads about 300 MB, which can take a few minutes.");
const root = await (local ? ownRoot(local) : copied());
['home-baseline.ts', 'codex-setup.ts'].forEach((script) => {
  const { status } = spawnSync(
    process.execPath,
    [join(root, 'skills', 'init', 'scripts', script), '--home', resolve(home), '--write'],
    { stdio: ['ignore', 'inherit', 'inherit'] }
  );
  if (status !== 0) {
    process.exit(status ?? 1);
  }
});
console.log(`${resolve(home)} is connected to Codex, from ${root}.`);
