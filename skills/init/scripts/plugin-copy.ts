#!/usr/bin/env bun
/**
 * Makes or refreshes the fixed copy of the plugin that homes run where Codex installed it from a marketplace
 * (src/upgrade/plugin-copy.ts). The setup guide runs it from Codex's folder, in the operator's terminal, before the first
 * home is wired; after that the upgrade does, through `run_upgrade`. Prints its result as JSON; exit 1 when it failed.
 *
 * Usage: plugin-copy.ts [--switch]   --switch takes the copy to this marketplace from the one it came from
 */
import { resolve } from 'node:path';
import { PLUGIN_SOURCE_ROOT } from '../../../src/shared/naming';
import { refreshPluginCopy } from '../../../src/upgrade/plugin-copy';

// This script runs from <Codex folder>/plugins/cache/<marketplace>/<plugin>/<version>; anywhere else, the copy is refused.
const codexDir = resolve(PLUGIN_SOURCE_ROOT, '..', '..', '..', '..', '..');
const result = await refreshPluginCopy({
  source: PLUGIN_SOURCE_ROOT,
  codexDir,
  isSwitch: process.argv.includes('--switch')
});
console.log(JSON.stringify(result));
process.exit(result.ok ? 0 : 1);
