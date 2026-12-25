#!/usr/bin/env bun
/**
 * Gives an agent its own Codex account, for the Codex account walk: makes the home's account folder, links the
 * operator's Codex settings into it through the Codex setup, and puts the current `agent` function in the shell profile a
 * new terminal reads. The sign-in is the operator's next command. Run in the operator's own terminal, since the agent
 * can't write either: `bun codex-account.ts --home=<agent home>`.
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { codexAccountOf } from '../../../src/config';
import { syncedBy } from '../../../src/home/cloud-sync';
import { isAgentHome } from '../../../src/shared/env';
import { stringsOf, valueAt } from '../../../src/shared/json-block';
import { bunFlags } from '../../../src/shared/naming';
import { setUpAgentCommand } from './claude-account';

const INIT_SCRIPTS = resolve(import.meta.dir, '..', '..', 'init', 'scripts');

/** Runs one of init's scripts on the home and gives back its report; throws what it says when it fails. */
const initScript = (name: string, home: string, args: readonly string[] = []): unknown => {
  const ran = Bun.spawnSync([process.execPath, ...bunFlags(), join(INIT_SCRIPTS, name), '--home', home, '--write', ...args]);
  if (ran.exitCode !== 0) {
    throw new Error(ran.stderr.toString().trim() || `${name} failed`);
  }
  return JSON.parse(ran.stdout.toString());
};

/** Codex resolves a relative path in the linked settings from the account folder, where the file it names isn't. */
export const checkSettingsLoad = (home: string): void => {
  const asked = Bun.spawnSync(['codex', 'mcp', 'list'], { env: { ...process.env, CODEX_HOME: codexAccountOf(home) } });
  if (asked.exitCode !== 0) {
    throw new Error(
      `Codex can't load your settings from the agent's folder, so \`agent --codex\` won't start: ${asked.stderr.toString().trim()}\nIf that names a file, give its full path in your own Codex config.toml, then run this again.`
    );
  }
};

/**
 * Makes and links the account folder, and gives back what else it changed in the home, a line each. The home's own rules
 * come first, since they keep the folder out of its history and the sign-in away from the agent.
 */
export const makeAccount = (home: string, setupArgs: readonly string[] = []): string[] => {
  const baseline = initScript('home-baseline.ts', home);
  mkdirSync(codexAccountOf(home), { recursive: true, mode: 0o700 });
  const wiring = initScript('codex-setup.ts', home, setupArgs);
  const restores = [baseline, wiring].map((report) => valueAt(report, 'restore')).filter((line) => typeof line === 'string');
  return [
    ...stringsOf(valueAt(baseline, 'changes')),
    ...stringsOf(valueAt(baseline, 'manual')),
    ...stringsOf(valueAt(wiring, 'notes')),
    ...(valueAt(wiring, 'hooks', 'changed') === true
      ? ["The agent's Codex hooks changed: run /hooks in its next Codex session and trust them, or it starts without its memory."]
      : []),
    ...restores.map((line) => `To put the files back as they were: ${line}`)
  ];
};

/** Why this home can't have an account of its own; undefined when it can. */
export const refusal = (home: string, platform: NodeJS.Platform = process.platform): string | undefined => {
  if (platform === 'win32') {
    return "An agent's own Codex account isn't set up on Windows yet.";
  }
  if (!home || !isAgentHome(home)) {
    return 'Usage: bun codex-account.ts --home=<agent home>';
  }
  const service = syncedBy(home);
  return service
    ? `${home} is synced by ${service}, which would copy Codex's open databases while it writes them. Keep this agent on your main Codex account, or move its folder out of ${service} first.`
    : undefined;
};

if (import.meta.main) {
  const given = process.argv.find((arg) => arg.startsWith('--home='))?.slice('--home='.length);
  const home = given ? resolve(given) : '';
  try {
    const refused = refusal(home);
    if (refused) {
      throw new Error(refused);
    }
    makeAccount(home).forEach((line) => console.log(line));
    checkSettingsLoad(home);
    console.log(
      `${setUpAgentCommand(home)}\nOpen a new terminal, then sign the agent in: cd "${home}" && agent --codex login\nAfter that, start it with: agent --codex`
    );
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
