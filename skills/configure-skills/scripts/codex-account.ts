#!/usr/bin/env bun
/**
 * Gives an agent its own Codex account, for the Codex account walk: makes its account folder, links the operator's Codex
 * settings into it through the Codex setup, and puts the current `agent` function in the shell profile a new terminal
 * reads. The sign-in is the operator's next command. Run in the operator's own terminal, since the agent can write
 * neither: `bun codex-account.ts --home=<agent home>`, and `--remove` to take the account off again.
 */
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  activateCodexAccount,
  codexAccountFor,
  codexAccountOf,
  linkOperatorSettings,
  releaseCodexAccount,
  signOutCommands
} from '../../../src/home/codex-account';
import { isAgentHome } from '../../../src/shared/env';
import { stringsOf, valueAt } from '../../../src/shared/json-block';
import { bunFlags } from '../../../src/shared/naming';
import { flagOf } from '../../../src/shared/utils';
import { setUpAgentCommand } from './claude-account';

const INIT_SCRIPTS = resolve(import.meta.dir, '..', '..', 'init', 'scripts');

interface PrepareOptions {
  userHome?: string;
  say?: (line: string) => void;
}

/** Runs a command and gives back what it prints; throws what `failed` makes of its complaint. */
const run = (command: string[], env: Record<string, string>, failed: (why: string) => string): string => {
  const [name = '', ...args] = command;
  // On Windows npm installs codex as a .cmd file, which only a shell starts; its arguments here need no quotes.
  const shell = process.platform === 'win32' && name === 'codex';
  const ran = spawnSync(name, args, { env: { ...process.env, ...env }, encoding: 'utf-8', shell });
  if (ran.status !== 0) {
    throw new Error(failed((ran.error?.message ?? ran.stderr).trim()));
  }
  return ran.stdout;
};

/** Codex resolves a relative path in the linked settings from the account folder, where the file it names isn't. */
const checkSettingsLoad = (account: string): void => {
  run(
    ['codex', 'mcp', 'list'],
    { CODEX_HOME: account },
    (why) =>
      `Codex can't load your settings from the agent's folder: ${why}\nIf that names a file, give its full path in your own Codex config.toml, then run this again.`
  );
};

/**
 * Gets the home's account ready, saying what it changes as it goes, and returns the folder. It isn't in use yet, so a
 * set-up that fails on the way leaves the agent on the account it had. The home's own rules come first, since they keep
 * the sign-in from the agent.
 */
export const prepareAccount = (
  home: string,
  { userHome = homedir(), say = console.log }: PrepareOptions = {}
): string => {
  const initScript = (name: string): unknown => {
    const report: unknown = JSON.parse(
      run(
        [process.execPath, ...bunFlags(), join(INIT_SCRIPTS, name), '--home', home, '--write'],
        { HOME: userHome },
        (why) => why || `${name} failed`
      )
    );
    ['changes', 'manual', 'notes'].flatMap((key) => stringsOf(valueAt(report, key))).forEach((line) => say(line));
    const restore = valueAt(report, 'restore');
    if (typeof restore === 'string') {
      say(`To put the files back as they were: ${restore}`);
    }
    return report;
  };
  initScript('home-baseline.ts');
  const wiring = initScript('codex-setup.ts');
  if (valueAt(wiring, 'signInBlocked') !== true) {
    throw new Error(
      `The rules that keep the sign-in from the agent aren't in force in Codex here. Either ${join(home, '.codex', 'config.toml')} picks a permission profile of your own (remove default_permissions), or this home's Claude settings hold the Read(~/.local/state/agentlayer/…) rules under allow or ask (move them to deny). Then run this again.`
    );
  }
  if (valueAt(wiring, 'hooks', 'changed') === true) {
    say(
      "The agent's Codex hooks changed: run /hooks in its next Codex session and trust them, or it starts without its memory."
    );
  }
  const account = codexAccountFor(home, userHome);
  if (valueAt(wiring, 'account') !== account) {
    linkOperatorSettings(account, String(valueAt(wiring, 'operatorDir'))).forEach((line) => say(line));
  }
  checkSettingsLoad(account);
  return account;
};

const signOut = (account: string, [command = [], ...others]: string[][] = signOutCommands(account)): void => {
  try {
    run(command, { CODEX_HOME: account }, (why) =>
      `Codex didn't sign out, so nothing changed: ${why}\nIf this agent was never signed in, there is nothing to sign out: delete ${account} and it is back on your main account.`);
  } catch (err) {
    if (others.length === 0) {
      throw err;
    }
    signOut(account, others);
  }
};

/** Signs the agent out and gives it back the operator's account; its sessions stay. Returns the line that says so. */
export const removeAccount = (home: string, userHome: string = homedir()): string => {
  const account = codexAccountOf(home, userHome);
  if (!account) {
    return 'This agent has no Codex account of its own.';
  }
  signOut(account);
  releaseCodexAccount(account);
  return `Signed out. This agent uses your main Codex account again; its own sessions are still in ${account}.`;
};

const setUp = (home: string): void => {
  const account = prepareAccount(home);
  const command = setUpAgentCommand(home);
  activateCodexAccount(account);
  console.log(
    `Its Codex folder is ${account}.\n${command}\nOpen a new terminal, then sign the agent in: cd "${home}" && agent --codex login\nAfter that, start it with: agent --codex`
  );
};

if (import.meta.main) {
  const given = flagOf(process.argv, 'home');
  const home = given ? resolve(given) : '';
  try {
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
