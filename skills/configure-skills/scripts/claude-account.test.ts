import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { agentCommandState, installAgentFunction, profileFor, withoutAgentFunctions } from './claude-account';

const TEMPLATE = readFileSync(resolve(import.meta.dir, '..', '..', '..', 'templates', 'shell', 'agent.sh'), 'utf-8');

const pasted = [
  '# my billing helper',
  'agent() {',
  '  local s=$PWD/.state/secrets/.env.claude.json',
  '  [[ -f $s ]] && set -- --settings "$s" "$@"',
  '  claude "$@"',
  '}'
].join('\n');

describe('withoutAgentFunctions', () => {
  test('drops every agent function that runs claude, with the comment above it, in any shape', () => {
    const text = [
      'export PATH=x',
      pasted,
      'agent() { claude --settings "$PWD/.state/secrets/.env.claude.json" "$@"; }',
      'function agent {',
      '  claude "$@"',
      '}',
      'alias ll=ls'
    ].join('\n');
    expect(withoutAgentFunctions(text)).toBe('export PATH=x\nalias ll=ls');
  });

  test('keeps an agent function that has nothing to do with claude, and its comment', () => {
    const text = '# ssh helper\nagent() {\n  ssh-agent "$@"\n}\n';
    expect(withoutAgentFunctions(text)).toBe(text);
  });
});

describe('installAgentFunction', () => {
  const setUp = (profile?: string) => {
    const root = mkdtempSync(resolve(tmpdir(), 'agentlayer-claude-account-'));
    const home = join(root, 'Acme');
    mkdirSync(join(home, '.state'), { recursive: true });
    const file = join(root, '.zshrc');
    if (profile !== undefined) {
      writeFileSync(file, profile);
    }
    return { home, file };
  };

  test('swaps the old function for the current one, and keeps the old file in the home, not beside the profile', () => {
    const before = `export PATH=x\n\n${pasted}\n\nalias ll=ls\n`;
    const { home, file } = setUp(before);
    const backup = installAgentFunction(file, home);
    expect(backup).toStartWith(join(home, '.state', 'updates', 'agent-command-'));
    expect(readFileSync(backup ?? '', 'utf-8')).toBe(before);
    expect(readFileSync(file, 'utf-8')).toBe(`export PATH=x\n\nalias ll=ls\n${TEMPLATE}`);
  });

  test('a second run leaves the profile exactly as the first did, and the first copy too', () => {
    const before = `export PATH=x\n\n${pasted}\n`;
    const { home, file } = setUp(before);
    const backup = installAgentFunction(file, home);
    const once = readFileSync(file, 'utf-8');
    installAgentFunction(file, home);
    expect(readFileSync(file, 'utf-8')).toBe(once);
    expect(readFileSync(backup ?? '', 'utf-8')).toBe(before);
  });

  test('starts a profile that does not exist yet', () => {
    const { home, file } = setUp();
    expect(installAgentFunction(file, home)).toBeUndefined();
    expect(readFileSync(file, 'utf-8')).toBe(TEMPLATE.trimStart());
  });
});

test('agentCommandState knows the current command from an older one, wherever a shell loads it from', () => {
  const stateOf = (files: Record<string, string>): string => {
    const user = mkdtempSync(resolve(tmpdir(), 'agentlayer-agent-command-'));
    Object.entries(files).forEach(([name, text]) => writeFileSync(join(user, name), text));
    return agentCommandState(join(user, '.zshrc'));
  };
  const uncommented = TEMPLATE.replace(/^#.*\n/m, '');
  expect(stateOf({})).toBe('none');
  expect(stateOf({ '.zshrc': 'agent() {\n  ssh-agent "$@"\n}\n' })).toBe('none');
  expect(stateOf({ '.zshrc': `export PATH=x\n${pasted}\n` })).toBe('older');
  expect(stateOf({ '.zprofile': `${pasted}\n` })).toBe('older');
  expect(stateOf({ '.zshrc': `export PATH=x\n${TEMPLATE}alias ll=ls\n` })).toBe('current');
  expect(stateOf({ '.zshrc': uncommented }), 'its comment is no part of it').toBe('current');
  expect(stateOf({ '.zshrc': TEMPLATE, '.zprofile': pasted }), 'zsh reads .zshrc last').toBe('current');
  expect(stateOf({ '.zshrc': `${TEMPLATE}\n${pasted}\n` }), 'a shell keeps the last one').toBe('older');
});

test.skipIf(process.platform === 'win32')('agent-command brings an older command up to date once', () => {
  const user = mkdtempSync(resolve(tmpdir(), 'agentlayer-agent-command-'));
  const home = join(user, 'My Agents', 'Acme');
  mkdirSync(join(home, '.state'), { recursive: true });
  const previous = TEMPLATE.replace('codex --no-daemon ', 'codex ');
  writeFileSync(join(user, '.zshrc'), `export PATH=x\n${previous}`);
  const run = (command: string[]): string =>
    Bun.spawnSync(command, { env: { ...process.env, HOME: user, SHELL: '/bin/zsh' } }).stdout.toString();
  const check = () => JSON.parse(run(['bun', join(import.meta.dir, 'agent-command.ts'), '--home', home, '--check']));

  const before = check();
  expect(before.state).toBe('older');
  expect(readdirSync(join(home, '.state')), 'a check writes nothing').toEqual([]);
  run(['sh', '-c', before.command]);
  expect(readFileSync(join(user, '.zshrc'), 'utf-8')).toBe(`export PATH=x\n${TEMPLATE}`);
  expect(check()).toEqual({ state: 'current', profile: join(user, '.zshrc') });
  expect(run(['sh', '-c', before.command])).toContain('already the current one');
  expect(readdirSync(join(home, '.state', 'updates')), 'one copy, in the home').toHaveLength(1);
  expect(readdirSync(user).filter((name) => name.includes('zshrc'))).toEqual(['.zshrc']);
});

test('profileFor picks the profile a new terminal reads', () => {
  expect(
    (
      [
        ['/bin/zsh', 'linux'],
        ['/bin/bash', 'darwin'],
        ['/bin/bash', 'linux'],
        [undefined, 'darwin'],
        [undefined, 'linux']
      ] as const
    ).map(([shell, platform]) => basename(profileFor('/u', shell, platform)))
  ).toEqual(['.zshrc', '.bash_profile', '.bashrc', '.zshrc', '.bashrc']);
});
