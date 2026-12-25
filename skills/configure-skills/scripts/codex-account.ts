#!/usr/bin/env bun
/**
 * Gives an agent its own Codex account, for the Codex account walk: makes its account folder, links the operator's Codex
 * settings into it through the Codex setup, and puts the current `agent` function in the shell profile a new terminal
 * reads. The sign-in is the operator's next command. Run in the operator's own terminal, since the agent can write
 * neither: `bun codex-account.ts --home=<agent home>`, and `--remove` to take the account off again.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  claimCodexAccount,
  codexAccountOf,
  releaseCodexAccount,
  signOutCommand
} from '../../../src/home/codex-account';
import { isAgentHome } from '../../../src/shared/env';
import { stringsOf, valueAt } from '../../../src/shared/json-block';
import { bunFlags } from '../../../src/shared/naming';
import { flagOf } from '../../../src/shared/utils';
import { setUpAgentCommand } from './claude-account';

const INIT_SCRIPTS = resolve(import.meta.dir, '..', '..', 'init', 'scripts');

/** Runs a command and gives back what it prints; throws what `failed` makes of its complaint. */
const run = (command: string[], env: Record<string, string>, failed: (why: string) => string): string => {
  const ran = Bun.spawnSync(command, { env: { ...process.env, ...env } });
  if (ran.exitCode !== 0) {
    throw new Error(failed(ran.stderr.toString().trim()));
  }
  return ran.stdout.toString();
};

/** Runs one of init's scripts on the home and gives back its report. */
const initScript = (name: string, home: string, userHome: string, args: readonly string[] = []): unknown =>
  JSON.parse(
    run(
      [process.execPath, ...bunFlags(), join(INIT_SCRIPTS, name), '--home', home, '--write', ...args],
      { HOME: userHome },
      (why) => why || `${name} failed`
    )
  );

/** Codex resolves a relative path in the linked settings from the account folder, where the file it names isn't. */
export const checkSettingsLoad = (account: string): void => {
  run(
    ['codex', 'mcp', 'list'],
    { CODEX_HOME: account },
    (why) =>
      `Codex can't load your settings from the agent's folder, so \`agent --codex\` won't start: ${why}\nIf that names a file, give its full path in your own Codex config.toml, then run this again.`
  );
};

/**
 * Makes and links the account folder, and gives back the folder and what else it changed in the home, a line each. The
 * home's own rules come first, since they keep the sign-in from the agent.
 */
export const makeAccount = (
  home: string,
  userHome: string = homedir(),
  setupArgs: readonly string[] = []
): { account: string; said: string[] } => {
  const baseline = initScript('home-baseline.ts', home, userHome);
  const account = claimCodexAccount(home, userHome);
  const wiring = initScript('codex-setup.ts', home, userHome, setupArgs);
  return {
    account,
    said: [
      ...stringsOf(valueAt(baseline, 'changes')),
      ...stringsOf(valueAt(baseline, 'manual')),
      ...stringsOf(valueAt(wiring, 'notes')),
      ...(valueAt(wiring, 'hooks', 'changed') === true
        ? [
            "The agent's Codex hooks changed: run /hooks in its next Codex session and trust them, or it starts without its memory."
          ]
        : []),
      ...stringsOf([valueAt(baseline, 'restore'), valueAt(wiring, 'restore')]).map(
        (line) => `To put the files back as they were: ${line}`
      )
    ]
  };
};

/** Signs the agent out and gives it back the operator's account; its sessions stay. Returns the line that says so. */
export const removeAccount = (home: string, userHome: string = homedir()): string => {
  const account = codexAccountOf(home, userHome);
  if (!account) {
    return 'This agent has no Codex account of its own.';
  }
  run(signOutCommand(account), { CODEX_HOME: account }, (why) => `Codex didn't sign out, so nothing changed: ${why}`);
  releaseCodexAccount(account);
  return `Signed out. This agent uses your main Codex account again; its own sessions are still in ${account}.`;
};

const setUp = (home: string): void => {
  const { account, said } = makeAccount(home);
  said.forEach((line) => console.log(line));
  checkSettingsLoad(account);
  console.log(
    `Its Codex folder is ${account}.\n${setUpAgentCommand(home)}\nOpen a new terminal, then sign the agent in: cd "${home}" && agent --codex login\nAfter that, start it with: agent --codex`
  );
};

if (import.meta.main) {
  const given = flagOf(process.argv, 'home');
  const home = given ? resolve(given) : '';
  try {
    if (process.platform === 'win32') {
      throw new Error("An agent's own Codex account isn't set up on Windows yet.");
    }
    if (!home || !isAgentHome(home)) {
      throw new Error('Usage: bun codex-account.ts --home=<agent home> [--remove]');
    }
    if (process.argv.includes('--remove')) {
      console.log(removeAccount(home));
    } else {
      setUp(home);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
