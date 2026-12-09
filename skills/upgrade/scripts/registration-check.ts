#!/usr/bin/env bun
/**
 * Preflight for the upgrade skill: is this plugin registered the way the current release expects, on each host?
 * Prints `checkRegistration`'s report as JSON.
 *
 * Usage: registration-check.ts --home <dir> [--plugin-root <dir>] [--claude-dir <dir>] [--codex-dir <dir>] [--gemini-dir <dir>]
 */
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { PLUGIN_SOURCE_ROOT } from '../../../src/shared/naming';
import { checkRegistration } from '../../../src/upgrade/registration';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};
const home = flag('home');
if (!home) {
  process.stderr.write(
    'usage: registration-check.ts --home <dir> [--plugin-root <dir>] [--claude-dir <dir>] [--codex-dir <dir>] [--gemini-dir <dir>]\n'
  );
  process.exit(2);
}

const report = checkRegistration({
  home: resolve(home),
  pluginRoot: resolve(flag('plugin-root') ?? PLUGIN_SOURCE_ROOT),
  claudeDir: resolve(flag('claude-dir') ?? resolve(homedir(), '.claude')),
  codexDir: resolve(flag('codex-dir') ?? resolve(homedir(), '.codex')),
  geminiDir: resolve(flag('gemini-dir') ?? resolve(homedir(), '.gemini'))
});
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
