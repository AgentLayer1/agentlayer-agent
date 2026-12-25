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
import { delimiter, join } from 'node:path';
import { localStateRoot } from '../../../src/home/local-state';
import { pluginName } from '../../../src/shared/naming';
import { codexAccountOf } from '../../../src/home/codex-account';
import { checkSettingsLoad, makeAccount, removeAccount } from './codex-account';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'codex-account-')));
const { PATH } = process.env;
afterAll(() => {
  process.env.PATH = PATH;
  rmSync(ROOT, { recursive: true, force: true });
});

const setUp = (name: string) => {
  const [home, theirs] = [join(ROOT, name, 'Nova'), join(ROOT, name, 'codex')];
  [join(home, '.state'), join(theirs, 'rules')].forEach((dir) => mkdirSync(dir, { recursive: true }));
  writeFileSync(join(home, '.state', 'version.json'), JSON.stringify({ plugin: pluginName() }));
  const config = join(theirs, 'config.toml');
  writeFileSync(config, '# mine\n');
  const none = ['--claude-user-settings', join(ROOT, 'none.json'), '--models-cache', join(ROOT, 'none-models.json')];
  // The account goes under the user's folder, which must never be the real one.
  const user = join(ROOT, name);
  const make = (): string => makeAccount(home, user, ['--codex-user-config', config, ...none]).said.join('\n');
  return { home, user, theirs, config, account: join(localStateRoot(user), 'Nova.codex'), make };
};

/** Runs `use` with a codex that runs `script`. */
const withCodex = (script: string, use: () => void): void => {
  const bin = mkdtempSync(join(ROOT, 'bin-'));
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, 'codex'), 0o755);
  process.env.PATH = [bin, PATH].join(delimiter);
  try {
    use();
  } finally {
    process.env.PATH = PATH;
  }
};

describe.skipIf(process.platform === 'win32')('makeAccount', () => {
  test("links the operator's settings and none of Codex's own data, after the rules that keep the sign-in from the agent", () => {
    const { home, theirs, config, account, make } = setUp('links');
    ['AGENTS.override.md', 'work.config.toml', 'auth.json', 'config.toml.bak'].forEach((name) =>
      writeFileSync(join(theirs, name), '')
    );
    ['agents', 'sessions'].forEach((name) => mkdirSync(join(theirs, name)));
    const said = make();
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
    expect(make()).not.toContain('/hooks');
    expect(readlinkSync(join(account, 'config.toml'))).toBe(config);
    expect(readlinkSync(join(account, 'hooks.json'))).toBe(join(theirs, 'hooks.json'));
    expect(lstatSync(join(account, 'skills')).isSymbolicLink()).toBe(false);
  });

  test("stops when the home's rules can't be written, with no account folder, and when Codex can't load the settings", () => {
    const broken = setUp('broken');
    mkdirSync(join(broken.home, '.claude'));
    writeFileSync(join(broken.home, '.claude', 'settings.json'), '{ not json');
    expect(broken.make).toThrow('settings.json');
    expect(existsSync(broken.account)).toBe(false);

    const { account, make } = setUp('refused');
    make();
    withCodex('echo "failed to read $CODEX_HOME/prof.md" >&2; exit 1', () =>
      expect(() => checkSettingsLoad(account)).toThrow(`failed to read ${account}/prof.md`)
    );
  });

  test('taking the account off signs out first, keeps the sessions, and changes nothing when Codex refuses', () => {
    const { home, user, account, make } = setUp('removed');
    expect(removeAccount(home, user)).toContain('no Codex account');
    make();
    withCodex('echo locked >&2; exit 1', () => expect(() => removeAccount(home, user)).toThrow('locked'));
    expect(codexAccountOf(home, user)).toBe(account);
    const said = join(ROOT, 'said');
    withCodex(`echo "$CODEX_HOME $*" > "${said}"`, () => expect(removeAccount(home, user)).toContain(account));
    expect(readFileSync(said, 'utf-8')).toBe(`${account} -c cli_auth_credentials_store=auto logout\n`);
    expect(codexAccountOf(home, user)).toBeUndefined();
    expect(existsSync(join(account, 'config.toml'))).toBe(true);
  });
});
