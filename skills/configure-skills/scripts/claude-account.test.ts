import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { installAgentFunction, profileFor, withoutAgentFunctions } from './claude-account';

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

  test('swaps the old function for the current one, and keeps the old file with the home’s secrets, which the agent can’t read', () => {
    const before = `export PATH=x\n\n${pasted}\n\nalias ll=ls\n`;
    const { home, file } = setUp(before);
    const backup = installAgentFunction(file, home);
    expect(backup).toStartWith(join(home, '.state', 'secrets', 'agent-command-'));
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
