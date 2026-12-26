import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pluginName } from '../../../src/shared/naming';
import { activateCodexAccount, codexAccountOf, codexAccountsRoot } from '../../../src/home/codex-account';
import { prepareAccount, removeAccount } from './codex-account';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'codex-account-')));
const { PATH, CODEX_HOME } = process.env;
afterAll(() => {
  process.env.PATH = PATH;
  process.env.CODEX_HOME = CODEX_HOME;
  rmSync(ROOT, { recursive: true, force: true });
});

/** Runs `use` with a codex that runs `script`. */
const withCodex = <T>(script: string, use: () => T): T => {
  const bin = mkdtempSync(join(ROOT, 'bin-'));
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, 'codex'), 0o755);
  process.env.PATH = [bin, PATH].join(delimiter);
  try {
    return use();
  } finally {
    process.env.PATH = PATH;
  }
};

const setUp = (name: string) => {
  // The account goes under the user's folder, which must never be the real one.
  const user = join(ROOT, name);
  const [home, theirs] = [join(user, 'Nova'), join(user, 'codex')];
  [join(home, '.state'), join(theirs, 'rules')].forEach((dir) => mkdirSync(dir, { recursive: true }));
  writeFileSync(join(home, '.state', 'version.json'), JSON.stringify({ plugin: pluginName() }));
  const config = join(theirs, 'config.toml');
  writeFileSync(config, '# mine\n');
  const prepare = (codex = 'exit 0'): string => {
    const said: string[] = [];
    process.env.CODEX_HOME = theirs;
    withCodex(codex, () => prepareAccount(home, { userHome: user, say: (line) => said.push(line) }));
    return said.join('\n');
  };
  const account = join(codexAccountsRoot(user), 'Nova.codex');
  const make = (codex?: string): string => {
    const said = prepare(codex);
    activateCodexAccount(account);
    return said;
  };
  return { home, user, theirs, config, account, prepare, make };
};

describe.skipIf(process.platform === 'win32')('prepareAccount', () => {
  test("links the operator's settings and none of Codex's own data, after the rules that keep the sign-in from the agent", () => {
    const { home, user, theirs, config, account, make } = setUp('links');
    ['AGENTS.override.md', 'work.config.toml', 'auth.json', 'config.toml.bak'].forEach((name) =>
      writeFileSync(join(theirs, name), '')
    );
    ['agents', 'sessions'].forEach((name) => mkdirSync(join(theirs, name)));
    const said = make();
    expect(codexAccountOf(home, user)).toBe(account);
    const links = ['AGENTS.override.md', 'agents', 'config.toml', 'rules', 'work.config.toml'];
    links.forEach((name) => expect(readlinkSync(join(account, name))).toBe(join(theirs, name)));
    ['auth.json', 'config.toml.bak', 'sessions'].forEach((name) =>
      expect(existsSync(join(account, name)), name).toBe(false)
    );
    expect(statSync(account).mode & 0o777).toBe(0o700);
    expect(readFileSync(config, 'utf-8')).toBe('# mine\n');
    const { deny } = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf-8')).permissions;
    expect(deny).toContain('Read(~/.local/state/agentlayer/*.codex/auth.json)');
    ['Blocks', '/hooks', 'To put the files back'].forEach((part) => expect(said).toContain(part));
  });

  test('a second run adds what the operator added, repairs a link that leads nowhere, and leaves a real file alone', () => {
    const { theirs, config, account, make } = setUp('again');
    make();
    rmSync(join(account, 'config.toml'));
    symlinkSync('/Users/ada-old/.codex/config.toml', join(account, 'config.toml'));
    mkdirSync(join(account, 'skills'));
    mkdirSync(join(theirs, 'skills'));
    writeFileSync(join(theirs, 'hooks.json'), '{}');
    const said = make();
    expect(said).not.toContain('/hooks');
    expect(said.split(join(account, 'skills')), 'said once').toHaveLength(2);
    expect(readlinkSync(join(account, 'config.toml'))).toBe(config);
    expect(readlinkSync(join(account, 'hooks.json'))).toBe(join(theirs, 'hooks.json'));
    expect(lstatSync(join(account, 'skills')).isSymbolicLink()).toBe(false);
  });

  test.each([
    ['its Claude settings', '.claude/settings.json', '{ not json', 'settings.json'],
    ['its Codex settings', '.codex/config.toml', 'invalid = [', 'config.toml'],
    ['a permission profile of its own', '.codex/config.toml', 'default_permissions = "mine"', 'default_permissions'],
    [
      'a rule moved to ask',
      '.claude/settings.json',
      '{ "permissions": { "ask": ["Read(~/.local/state/agentlayer/*.codex/auth.json)"] } }',
      'move them to deny'
    ]
  ])(
    'stops with no account when the rules that keep the sign-in from the agent are held up by %s',
    (name, file, text, why) => {
      const { home, account, make } = setUp(name);
      mkdirSync(dirname(join(home, file)));
      writeFileSync(join(home, file), text);
      expect(make).toThrow(why);
      expect(existsSync(account)).toBe(false);
    }
  );

  test("a prepared account isn't in use yet, and one in use stays so when Codex can't load the settings from it", () => {
    const { home, user, account, prepare, make } = setUp('refused');
    const refuses = 'echo "failed to read $CODEX_HOME/prof.md" >&2; exit 1';
    expect(() => prepare(refuses)).toThrow(`failed to read ${account}/prof.md`);
    prepare();
    expect(codexAccountOf(home, user)).toBeUndefined();
    make();
    expect(() => prepare(refuses)).toThrow('prof.md');
    expect(codexAccountOf(home, user)).toBe(account);
  });

  test('taking the account off signs out first, keeps the sessions, and changes nothing when Codex refuses', () => {
    const { home, user, account, make } = setUp('removed');
    expect(removeAccount(home, user)).toContain('no Codex account');
    make();
    withCodex('echo locked >&2; exit 1', () => expect(() => removeAccount(home, user)).toThrow('locked'));
    expect(codexAccountOf(home, user)).toBe(account);
    const said = join(user, 'said');
    withCodex(`echo "$CODEX_HOME $*" > "${said}"`, () => expect(removeAccount(home, user)).toContain(account));
    expect(readFileSync(said, 'utf-8')).toBe(`${account} -c cli_auth_credentials_store=auto logout\n`);
    expect(codexAccountOf(home, user)).toBeUndefined();
    expect(existsSync(join(account, 'config.toml'))).toBe(true);
  });

  test('a sign-in kept in a file is signed out where there is no keychain to ask', () => {
    const { home, user, account, make } = setUp('no keychain');
    make();
    writeFileSync(join(account, 'auth.json'), '{}');
    withCodex('case "$*" in *=auto*) echo "no keychain" >&2; exit 1;; esac; rm "$CODEX_HOME/auth.json"', () =>
      expect(removeAccount(home, user)).toContain('Signed out')
    );
    expect(existsSync(join(account, 'auth.json'))).toBe(false);
  });
});
