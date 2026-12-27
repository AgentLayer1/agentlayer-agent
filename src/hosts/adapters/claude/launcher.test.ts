import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { claudeSubscriptionOf } from '@/config';
import { activateCodexAccount, codexAccountFor } from '@/home/codex-account';
import {
  AGENT_STARTS,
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
    expect(agentCommand(user)).toEqual({ current: true, older: [] });
    expect(agentCommand(user, AGENT_STARTS.codex)).toEqual({ current: true, older: [] });
  });

  test("an agent() from before --codex starts Claude Code on the agent's account, and not Codex", () => {
    const user = profile(
      '# AgentLayer: --codex\nagent() {\n  bun launch.js # .env.claude.json, missing "--codex"\n}\n'
    );
    expect(agentCommand(user).older).toEqual([]);
    expect(agentCommand(user, AGENT_STARTS.codex)).toEqual({ current: false, older: [join(user, '.zshrc')] });
    const older = profile('# AgentLayer: before launch.js or "--codex"\nagent() {\n  claude # .env.claude.json\n}\n');
    expect(agentCommand(older).older, 'a comment starts nothing').toHaveLength(1);
  });

  test('an older agent() holds the store back until a later one in the same file replaces it', () => {
    expect(agentCommand(profile(`${older}\n`))).toEqual({
      current: false,
      older: [expect.stringContaining('.zshrc')]
    });
    expect(agentCommand(profile(`${older}\n${current}`))).toEqual({ current: true, older: [] });
    expect(agentCommand(profile(`${current}${older}\n`)).older).toHaveLength(1);
  });

  test("ignores someone else's agent() and a profile without one", () => {
    expect(agentFunctions(profile('agent() {\n  ssh-agent "$@"\n}\n'))).toEqual([]);
    expect(agentCommand(tempDir('agentlayer-user-'))).toEqual({ current: false, older: [] });
  });
});

describe.skipIf(process.platform === 'win32')('agent, as each shell runs it', () => {
  const bin = tempDir('agentlayer-bin-');
  ['claude', 'codex', 'agy'].forEach((name) => {
    writeFileSync(join(bin, name), `#!/bin/sh\nprintf '%s|' ${name} "\${CODEX_HOME-unset}" "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  });
  const shells = ['zsh', 'bash'].filter((name) => Bun.which(name) !== null);
  const user = realpathSync(tempDir('agentlayer-user '));
  const agent = (shell: string, home: string, ...args: string[]): string =>
    Bun.spawnSync(
      [shell, '-c', `. "${AGENT_FUNCTION_TEMPLATE}"; agent "$@"; printf '%s' "\${CODEX_HOME-unset}"`, shell, ...args],
      {
        cwd: home,
        env: { HOME: user, PATH: [bin, process.env.PATH].join(delimiter) }
      }
    ).stdout.toString();

  test.each(shells)(
    "%s: --codex starts Codex on the home's own account, passes the rest on, and leaves nothing set",
    (shell) => {
      const [home, other] = ['Nova', 'Nova 2'].map((name) => join(user, shell, name)) as [string, string];
      [home, other].forEach((folder) => mkdirSync(folder, { recursive: true }));
      expect(agent(shell, home, '--codex', 'resume', 'a b'), 'no state folder yet').toBe(
        'codex|unset|resume|a b|unset'
      );
      const account = codexAccountFor(home, user);
      expect(agent(shell, home, '--codex'), 'its set-up not finished').toBe('codex|unset|unset');
      activateCodexAccount(account);
      expect(agent(shell, home, '--codex', 'resume', 'a b')).toBe(
        `codex|${account}|--no-daemon|-c|cli_auth_credentials_store=auto|resume|a b|unset`
      );
      expect(agent(shell, other, '--codex'), 'another home, its name the start of this one').toBe('codex|unset|unset');
      expect(agent(shell, home, '--continue')).toBe('claude|unset|--continue|unset');
      expect(agent(shell, home)).toBe('claude|unset|unset');
      expect(agent(shell, home, '--agy', '--resume', 'a b')).toBe('agy|unset|--resume|a b|unset');
    }
  );

  test.each(shells)('%s: --codex finds the account through a linked state folder, and starts under set -e', (shell) => {
    const [person, home, elsewhere] = ['person', 'Nova', 'elsewhere'].map((name) =>
      join(user, 'linked', shell, name)
    ) as [string, string, string];
    [join(person, '.local', 'state'), home, elsewhere].forEach((folder) => mkdirSync(folder, { recursive: true }));
    const start = (): string =>
      Bun.spawnSync([shell, '-ec', `. "${AGENT_FUNCTION_TEMPLATE}"; agent --codex`], {
        cwd: home,
        env: { HOME: person, PATH: [bin, process.env.PATH].join(delimiter) }
      }).stdout.toString();
    expect(start(), 'no state folder yet').toBe('codex|unset|');
    symlinkSync(elsewhere, join(person, '.local', 'state', 'agentlayer'));
    const account = codexAccountFor(home, person);
    activateCodexAccount(account);
    expect(start()).toBe(`codex|${account}|--no-daemon|-c|cli_auth_credentials_store=auto|`);
  });

  // A Mac's disk takes a folder's name in any case, and bash keeps the one that was typed.
  test.skipIf(process.platform !== 'darwin')('--codex finds the account from a folder typed in another case', () => {
    const home = join(user, 'case', 'Nova');
    mkdirSync(home, { recursive: true });
    const account = codexAccountFor(home, user);
    activateCodexAccount(account);
    const started = shells.map((shell) =>
      Bun.spawnSync([shell, '-c', `. "${AGENT_FUNCTION_TEMPLATE}"; cd "${home.toLowerCase()}" && agent --codex`], {
        cwd: user,
        env: { HOME: user, PATH: [bin, process.env.PATH].join(delimiter) }
      }).stdout.toString()
    );
    expect(started).toEqual(shells.map(() => `codex|${account}|--no-daemon|-c|cli_auth_credentials_store=auto|`));
  });

  test.skipIf(Bun.which('pwsh') === null)(
    "PowerShell: the same, and the operator's own CODEX_HOME comes back",
    () => {
      const [home, other] = ["Nova's", "Nova's 2"].map((name) => join(user, 'pwsh', name)) as [string, string];
      [home, other].forEach((folder) => mkdirSync(folder, { recursive: true }));
      const account = codexAccountFor(home, user);
      activateCodexAccount(account);
      const own = `codex|${account}|--no-daemon|-c|cli_auth_credentials_store=auto|`;
      const calls = [
        `. '${join(dirname(AGENT_FUNCTION_TEMPLATE), 'agent.ps1')}'`,
        `agent --codex resume 'a b'; "after:$env:CODEX_HOME"`,
        `$env:CODEX_HOME = '/theirs'; agent --codex; "after:$env:CODEX_HOME"; $env:CODEX_HOME = $null`,
        'agent --continue; ""',
        'agent; ""',
        `agent --agy --resume 'a b'; ""`,
        `Set-Location -LiteralPath '${other.replaceAll("'", "''")}'; agent --codex; ""`
      ];
      const ran = Bun.spawnSync(['pwsh', '-NoProfile', '-Command', calls.join('; ')], {
        cwd: home,
        env: {
          HOME: user,
          PATH: [bin, process.env.PATH].join(delimiter)
        }
      });
      expect(ran.stdout.toString().split('\n').filter(Boolean)).toEqual([
        `${own}resume|a b|after:`,
        `${own}after:/theirs`,
        'claude|unset|--continue|',
        'claude|unset|',
        'agy|unset|--resume|a b|',
        'codex|unset|'
      ]);
    },
    30_000
  );
});
