import { FOLDERS } from '@/config';
import { decideForHome } from '@/hooks/home-rules';
import { hostNamed } from '@/hosts/registry';
import type { ToolCall } from '@/hosts/contract';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const settingsFile = (): string => join(FOLDERS.HOME, '.claude', 'settings.json');
const withRules = (text: string): void => {
  mkdirSync(join(FOLDERS.HOME, '.claude'), { recursive: true });
  writeFileSync(settingsFile(), text);
};
const decide = (call: ToolCall) => {
  const host = hostNamed('codex');
  if (!host) {
    throw new Error('the Codex adapter is missing');
  }
  return decideForHome(host, { call });
};

beforeEach(() => withRules(JSON.stringify({ permissions: { deny: ['Bash(gh *)'], ask: ['Bash(git push *)'] } })));
afterEach(() => rmSync(settingsFile(), { force: true }));

describe('decideForHome', () => {
  test('refuses, asks or stays silent as the home says', () => {
    const shell = (command: string): ToolCall => ({ kind: 'shell', command });
    expect(decide(shell('gh pr list'))?.decision).toBe('deny');
    expect(decide(shell('git push origin main'))?.decision).toBe('force_ask');
    expect(decide(shell('git status'))).toBeNull();
    expect(decide({ kind: 'read', path: join(FOLDERS.HOME, '.state', 'secrets', 'key') })?.decision).toBe('deny');
  });

  test('the shell guard speaks before the rules', () => {
    const decision = decide({ kind: 'shell', command: 'bun test | tail -5 && git commit -m done' });
    expect(decision).toMatchObject({ decision: 'deny' });
  });

  test("rules that can't be read refuse every call", () => {
    withRules('{ "permissions": { "deny": "everything" } }');
    expect(decide({ kind: 'read', path: join(FOLDERS.HOME, 'USER.md') })).toMatchObject({
      decision: 'deny',
      reason: expect.stringContaining('policy check failed')
    });
  });
});
