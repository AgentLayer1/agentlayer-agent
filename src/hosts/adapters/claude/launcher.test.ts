import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { claudeSubscriptionOf } from '@/config';
import {
  agentCommand,
  agentFunctions,
  AGENT_FUNCTION_TEMPLATE,
  launcherOf,
  refreshLauncher
} from '@/hosts/adapters/claude/launcher';
import { ADAPTERS } from '@/keystore/registry';
import { secretsReadBlocked } from '@/shared/sandbox-probe';

const tempDir = (prefix: string): string => mkdtempSync(resolve(tmpdir(), prefix));

const homeWith = (settings?: unknown): string => {
  const home = tempDir('agentlayer-launch-');
  refreshLauncher(home);
  if (settings !== undefined) {
    writeFileSync(claudeSubscriptionOf(home), JSON.stringify(settings));
  }
  return home;
};

/** Runs the home's launcher in this process, where the preload stands in for the system secret store. */
const launch = async (home: string): Promise<{ printed: string[]; errors: string[]; code: unknown }> => {
  const printed: string[] = [];
  const errors: string[] = [];
  const log = spyOn(console, 'log').mockImplementation((line: string) => printed.push(line));
  const error = spyOn(console, 'error').mockImplementation((line: string) => errors.push(line));
  try {
    await import(launcherOf(home));
    return { printed, errors, code: process.exitCode };
  } finally {
    log.mockRestore();
    error.mockRestore();
    process.exitCode = 0;
  }
};

afterEach(() => {
  process.exitCode = 0;
});

// The sandbox this suite may run in refuses writes under any secrets folder.
describe.skipIf(secretsReadBlocked())('refreshLauncher', () => {
  test('writes a missing or changed launcher from the template, owner-only, and leaves a current one alone', () => {
    const home = tempDir('agentlayer-launch-');
    expect(refreshLauncher(home)).toBe(true);
    expect(statSync(launcherOf(home)).mode & 0o777).toBe(0o600);
    expect(refreshLauncher(home)).toBe(false);
    writeFileSync(launcherOf(home), 'console.log("edited")\n');
    expect(refreshLauncher(home)).toBe(true);
    expect(readFileSync(launcherOf(home), 'utf-8')).not.toContain('edited');
  });
});

describe.skipIf(secretsReadBlocked())('the launcher', () => {
  test('prints nothing in a home without a Claude account, so agent runs plain claude', async () => {
    expect(await launch(homeWith())).toEqual({ printed: [], errors: [], code: 0 });
  });

  test('prints the settings file itself while the token is in it', async () => {
    const home = homeWith({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-plain-1234', AGENT_SUBSCRIPTION: '1' } });
    const { printed } = await launch(home);
    expect(printed).toHaveLength(1);
    expect(resolve(printed[0] ?? '')).toBe(resolve(dirname(launcherOf(home)), '.env.claude.json'));
  });

  test("reads a stored token from the system store's item for this home, the one the keys CLI writes", async () => {
    const home = homeWith({
      model: 'opus',
      env: { CLAUDE_CODE_OAUTH_TOKEN: '@secret:system', AGENT_SUBSCRIPTION: '1' }
    });
    await ADAPTERS.system.set(home, 'CLAUDE_CODE_OAUTH_TOKEN', 'sk-ant-stored-1234');
    const { printed, code } = await launch(home);
    expect(code).toBe(0);
    expect(printed.map((line) => JSON.parse(line))).toEqual([
      { model: 'opus', env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-stored-1234', AGENT_SUBSCRIPTION: '1' } }
    ]);
  });

  test('starts nothing when the stored token is missing, and says which', async () => {
    const home = homeWith({ env: { CLAUDE_CODE_OAUTH_TOKEN: '@secret:system', AGENT_SUBSCRIPTION: '1' } });
    const { printed, errors, code } = await launch(home);
    expect([printed, code]).toEqual([[], 1]);
    expect(errors.join('\n')).toContain("CLAUDE_CODE_OAUTH_TOKEN isn't in the system secret store");
  });
});

describe('agentFunctions', () => {
  const profile = (content: string): string => {
    const user = tempDir('agentlayer-user-');
    writeFileSync(join(user, '.zshrc'), content);
    return user;
  };
  const older = [
    'agent() {',
    '  local s=$PWD/.state/secrets/.env.claude.json',
    '  [[ -f $s ]] && set -- --settings "$s" "$@"',
    '  claude "$@"',
    '}'
  ].join('\n');
  const current = readFileSync(AGENT_FUNCTION_TEMPLATE, 'utf-8');

  test('finds the shipped agent() with its comment line, and counts it current', () => {
    const user = profile(`export PATH=x\n\n${current}alias ll=ls\n`);
    expect(agentFunctions(user).map(({ lines }) => lines.join('\n'))).toEqual([current.trim()]);
    expect(agentCommand(user)).toEqual({ current: true, older: [], withoutCodex: [] });
  });

  test('an older agent() holds the store back until a later one in the same file replaces it', () => {
    expect(agentCommand(profile(`${older}\n`))).toEqual({
      current: false,
      older: [expect.stringContaining('.zshrc')],
      withoutCodex: [expect.stringContaining('.zshrc')]
    });
    expect(agentCommand(profile(`${older}\n${current}`))).toEqual({ current: true, older: [], withoutCodex: [] });
    expect(agentCommand(profile(`${current}${older}\n`)).older).toHaveLength(1);
  });

  test("ignores someone else's agent() and a profile without one", () => {
    expect(agentFunctions(profile('agent() {\n  ssh-agent "$@"\n}\n'))).toEqual([]);
    expect(agentCommand(tempDir('agentlayer-user-'))).toEqual({ current: false, older: [], withoutCodex: [] });
  });
});

describe.skipIf(process.platform === 'win32')('agent, as each shell runs it', () => {
  const bin = tempDir('agentlayer-bin-');
  ['claude', 'codex'].forEach((name) => {
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s|' ${name} "\${CODEX_HOME-unset}" "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  });
  const shells = ['zsh', 'bash'].filter((name) => Bun.which(name) !== null);
  const agent = (shell: string, home: string, ...args: string[]): string =>
    Bun.spawnSync([shell, '-c', `. "${AGENT_FUNCTION_TEMPLATE}"; agent "$@"; printf '%s' "\${CODEX_HOME-unset}"`, shell, ...args], {
      cwd: home,
      env: { PATH: [bin, process.env.PATH].join(delimiter) }
    }).stdout.toString();

  test.each(shells)('%s: --codex starts Codex on the account in the folder, passes the rest on, and leaves nothing set', (shell) => {
    const home = Bun.spawnSync(['pwd', '-P'], { cwd: tempDir('agentlayer-home ') }).stdout.toString().trim();
    expect(agent(shell, home, '--codex', 'resume', 'a b')).toBe('codex|unset|resume|a b|unset');
    const account = join(home, '.codex', 'account');
    mkdirSync(account, { recursive: true });
    expect(agent(shell, home, '--codex', 'resume', 'a b')).toBe(
      `codex|${account}|-c|cli_auth_credentials_store=auto|resume|a b|unset`
    );
    expect(agent(shell, home, '--continue')).toBe('claude|unset|--continue|unset');
    expect(agent(shell, home)).toBe('claude|unset|unset');
  });
});
