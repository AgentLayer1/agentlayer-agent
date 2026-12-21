import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { FOLDERS } from '@/config';
import { AGENT_FUNCTION_TEMPLATE, launcherOf } from '@/hosts/adapters/claude/launcher';
import { runKeys } from '@/keystore/command';
import { secretsReadBlocked } from '@/shared/sandbox-probe';

const userWith = (zshrc: string): string => {
  const user = mkdtempSync(resolve(tmpdir(), 'agentlayer-user-'));
  writeFileSync(join(user, '.zshrc'), zshrc);
  return user;
};

describe('keys and the Claude token', () => {
  test('refuses to store it while the shell profile ends on an agent() that passes the file as it is', async () => {
    const user = userWith(
      'agent() {\n  local s=$PWD/.state/secrets/.env.claude.json\n  [[ -f $s ]] && set -- --settings "$s" "$@"\n  claude "$@"\n}\n'
    );
    await expect(runKeys('move', ['CLAUDE_CODE_OAUTH_TOKEN'], user)).rejects.toThrow(
      `The agent() in ${join(user, '.zshrc')}`
    );
    await expect(runKeys('set', ['CLAUDE_CODE_OAUTH_TOKEN'], user)).rejects.toThrow('Nothing was stored');
  });

  // The sandbox this suite may run in refuses writes under any secrets folder.
  test.skipIf(secretsReadBlocked())(
    "writes the home's launcher before storing it, so the next agent never passes the reference itself",
    async () => {
      const user = userWith(await Bun.file(AGENT_FUNCTION_TEMPLATE).text());
      expect(existsSync(launcherOf(FOLDERS.HOME))).toBe(false);
      expect(await runKeys('move', ['CLAUDE_CODE_OAUTH_TOKEN'], user)).toBe(1);
      expect(existsSync(launcherOf(FOLDERS.HOME))).toBe(true);
    }
  );
});
