#!/usr/bin/env bun
/**
 * Puts an agent on its own Claude account, for the Claude account walk: asks for the token without showing it, saves it
 * in the home's `.env.claude.json`, and puts the current `agent` function in the shell profile a new terminal reads.
 * Run in the operator's own terminal, since the agent can reach neither: `bun claude-account.ts --home=<agent home>`.
 * `codex-account.ts` and `agent-command.ts` share the shell profile half.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { claudeSubscriptionOf } from '../../../src/config';
import { newBackup } from '../../../src/home/backups';
import { readValue } from '../../../src/keystore/command';
import { saveInFile, valueInFile } from '../../../src/keystore/keys';
import { parseSecretValue } from '../../../src/keystore/registry';
import { CLI_COMMAND } from '../../../src/shared/naming';
import { SHELL_PROFILES } from '../../../src/shared/shell-profiles';
import { readTextIfExists } from '../../../src/shared/text';
import { flagOf } from '../../../src/shared/utils';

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

export const AgentCommandState = { Current: 'current', Older: 'older', None: 'none' } as const;
export type AgentCommandState = (typeof AgentCommandState)[keyof typeof AgentCommandState];

const startsClaude = (text: string): boolean => withoutAgentFunctions(text) !== text;

/** Whether a new terminal's `agent` is this plugin's own; an older one counts in any profile beside `profile`. */
export const agentCommandState = (profile: string): AgentCommandState => {
  const template = readFileSync(TEMPLATE, 'utf-8');
  const text = readTextIfExists(profile);
  const others = text.replace(template.slice(template.indexOf('agent() {')).trim(), '');
  if (others !== text && !startsClaude(others)) {
    return AgentCommandState.Current;
  }
  const profiles = SHELL_PROFILES.map((name) => readTextIfExists(join(dirname(profile), name)));
  return [text, ...profiles].some(startsClaude) ? AgentCommandState.Older : AgentCommandState.None;
};

/** Copies the profile, which can hold keys of the operator's, where the agent can't read it, then rewrites it. Returns the copy. */
export const installAgentFunction = (profile: string, home: string): string | undefined => {
  const template = readFileSync(TEMPLATE, 'utf-8');
  if (!existsSync(profile)) {
    writeFileSync(profile, template.trimStart());
    return undefined;
  }
  const text = readFileSync(profile, 'utf-8');
  const backup = join(newBackup(dirname(claudeSubscriptionOf(home)), 'agent-command'), basename(profile));
  copyFileSync(profile, backup);
  // Written in place, so a profile that is a link into a dotfiles repo stays a link.
  writeFileSync(profile, `${withoutAgentFunctions(text).replace(/\n*$/, '\n')}${template}`);
  return backup;
};

/** The profile a new terminal of this operator's reads. */
export const profileNow = (): string => profileFor(homedir(), process.env.SHELL, process.platform);

/** Puts the current `agent` function in the profile a new terminal reads, and says where; on Windows, how to paste it. */
export const setUpAgentCommand = (home: string): string => {
  if (process.platform === 'win32') {
    return `Now paste ${join(dirname(TEMPLATE), 'agent.ps1')} at the end of your PowerShell profile, in place of an older function agent.`;
  }
  const profile = profileNow();
  if (agentCommandState(profile) === AgentCommandState.Current) {
    return `The agent command in ${profile} is already the current one.`;
  }
  const backup = installAgentFunction(profile, home);
  return `The agent command is in ${profile}${backup ? ` (the file as it was is in ${backup})` : ''}.`;
};

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

if (import.meta.main) {
  const given = flagOf(process.argv, 'home');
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
  console.log(`${setUpAgentCommand(home)}\nOpen a new terminal, then: cd "${home}" && agent`);
}
