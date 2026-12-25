#!/usr/bin/env bun
/**
 * Puts an agent on its own Claude account, for the Claude account walk: asks for the token without showing it, saves it
 * in the home's `.env.claude.json`, and puts the current `agent` function in the shell profile a new terminal reads.
 * Run in the operator's own terminal, since the agent can reach neither: `bun claude-account.ts --home=<agent home>`.
 * `codex-account.ts` shares the shell profile half.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { claudeSubscriptionOf } from '../../../src/config';
import { readValue } from '../../../src/keystore/command';
import { saveInFile, valueInFile } from '../../../src/keystore/keys';
import { parseSecretValue } from '../../../src/keystore/registry';
import { CLI_COMMAND } from '../../../src/shared/naming';

const TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';
const TEMPLATE = resolve(import.meta.dir, '..', '..', '..', 'templates', 'shell', 'agent.sh');

/** `.zshrc` for zsh, `.bash_profile` for bash on macOS (its Terminal starts a login shell), `.bashrc` elsewhere. */
export const profileFor = (user: string, shell: string | undefined, platform: NodeJS.Platform): string => {
  const name = basename(shell ?? (platform === 'darwin' ? 'zsh' : 'bash'));
  if (name === 'zsh') {
    return join(user, '.zshrc');
  }
  return join(user, name === 'bash' && platform === 'darwin' ? '.bash_profile' : '.bashrc');
};

const OPENS = /^\s*(function\s+)?agent\s*(\(\))?\s*\{/;
const CLOSES = /^\s*\}\s*$/;
const COMMENT = /^\s*#/;

interface Scan {
  out: string[];
  block: string[] | undefined;
}

const dropLast = (out: string[], matches: (line: string) => boolean): string[] =>
  out.length > 0 && matches(out.at(-1) ?? '') ? out.slice(0, -1) : out;

/**
 * An `agent` function that runs `claude` is dropped with the comment and the blank line above it, so repeated runs
 * don't pile up blank lines; any other is kept as it was.
 */
const close = ({ out }: Scan, block: string[]): Scan => {
  if (!block.some((line) => line.includes('claude'))) {
    return { out: [...out, ...block], block: undefined };
  }
  const uncommented = dropLast(out, (line) => COMMENT.test(line));
  return { out: dropLast(uncommented, (line) => line.trim() === ''), block: undefined };
};

/** The profile's text without any `agent` function that runs `claude`, in any of the shapes a shell accepts. */
export const withoutAgentFunctions = (text: string): string => {
  const scan = text.split('\n').reduce<Scan>(
    (state, line) => {
      if (state.block) {
        const block = [...state.block, line];
        return CLOSES.test(line) ? close(state, block) : { ...state, block };
      }
      if (OPENS.test(line)) {
        return /\}\s*$/.test(line) ? close(state, [line]) : { ...state, block: [line] };
      }
      return { ...state, out: [...state.out, line] };
    },
    { out: [], block: undefined }
  );
  return [...scan.out, ...(scan.block ?? [])].join('\n');
};

/** Backs the profile up into `<home>/.state/updates/agent-command-<stamp>/`, then rewrites it. Returns the backup. */
export const installAgentFunction = (profile: string, home: string, stamp: string): string | undefined => {
  const template = readFileSync(TEMPLATE, 'utf-8');
  if (!existsSync(profile)) {
    writeFileSync(profile, template.trimStart());
    return undefined;
  }
  const text = readFileSync(profile, 'utf-8');
  const backup = join(home, '.state', 'updates', `agent-command-${stamp}`, basename(profile));
  mkdirSync(dirname(backup), { recursive: true });
  copyFileSync(profile, backup);
  // Written in place, so a profile that is a link into a dotfiles repo stays a link.
  writeFileSync(profile, `${withoutAgentFunctions(text).replace(/\n*$/, '\n')}${template}`);
  return backup;
};

/** Puts the current `agent` function in the profile a new terminal reads, and says where. */
export const setUpAgentCommand = (home: string): string => {
  const profile = profileFor(homedir(), process.env.SHELL, process.platform);
  const backup = installAgentFunction(profile, home, new Date().toISOString().replace(/\D/g, '').slice(0, 14));
  return `The agent command is in ${profile}${backup ? ` (the file as it was is in ${backup})` : ''}.`;
};

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

if (import.meta.main) {
  const given = process.argv.find((arg) => arg.startsWith('--home='))?.slice('--home='.length);
  const home = given ? resolve(given) : '';
  if (!home || !existsSync(join(home, '.state'))) {
    fail('Usage: bun claude-account.ts --home=<agent home>');
  }
  const file = claudeSubscriptionOf(home);
  const saved = valueInFile(file, TOKEN);
  if (saved !== undefined && parseSecretValue(saved).kind === 'ref') {
    // Saving over a stored token would leave its copy in the store, so a stored one is replaced where it lives.
    console.log(
      `The token stays in your secret store (to replace it: ${CLI_COMMAND} keys set ${TOKEN} --home="${home}").`
    );
  } else {
    const prompt = saved
      ? 'Paste a new token (it stays hidden), or press Enter to keep the saved one: '
      : 'Paste the token (it stays hidden), then press Enter: ';
    const token = (await readValue(prompt)).trim();
    if (!token && !saved) {
      fail('No token was pasted; nothing was saved.');
    }
    if (token) {
      saveInFile(file, TOKEN, token);
    }
    console.log(token ? `Saved the token for ${basename(home)}.` : 'Kept the saved token.');
  }
  if (process.platform === 'win32') {
    console.log(
      `Now paste ${join(dirname(TEMPLATE), 'agent.ps1')} at the end of your PowerShell profile, then open a new window.`
    );
    process.exit(0);
  }
  console.log(`${setUpAgentCommand(home)}\nOpen a new terminal, then: cd "${home}" && agent`);
}
