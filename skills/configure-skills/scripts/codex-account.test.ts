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
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { codexAccountOf } from '../../../src/config';
import { pluginName } from '../../../src/shared/naming';
import { checkSettingsLoad, makeAccount, refusal } from './codex-account';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'codex-account-')));
const PATH = process.env.PATH;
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
  const make = () => makeAccount(home, ['--codex-user-config', config, ...none]);
  return { home, theirs, config, account: codexAccountOf(home), make };
};

describe.skipIf(process.platform === 'win32')('makeAccount', () => {
  test("links the operator's settings and none of Codex's own data, after the rules that protect the folder", () => {
    const { home, theirs, config, account, make } = setUp('links');
    ['AGENTS.override.md', 'work.config.toml', 'auth.json', 'config.toml.bak'].forEach((name) =>
      writeFileSync(join(theirs, name), '')
    );
    ['agents', 'sessions'].forEach((name) => mkdirSync(join(theirs, name)));
    const said = make().join('\n');
    const links = ['AGENTS.override.md', 'agents', 'config.toml', 'rules', 'work.config.toml'];
    links.forEach((name) => expect(readlinkSync(join(account, name))).toBe(join(theirs, name)));
    ['auth.json', 'config.toml.bak', 'sessions'].forEach((name) => expect(existsSync(join(account, name)), name).toBe(false));
    expect(statSync(account).mode & 0o777).toBe(0o700);
    expect(readFileSync(config, 'utf-8')).toBe('# mine\n');
    expect(readFileSync(join(home, '.gitignore'), 'utf-8')).toContain('.codex/account/');
    const { deny } = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf-8')).permissions;
    expect(deny).toEqual(expect.arrayContaining(['Edit(/.codex/account/**)', 'Read(/.codex/account/auth.json)']));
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
    expect(make().join('\n')).not.toContain('/hooks');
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

    const bin = join(ROOT, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\n[ "$1" = mcp ] || exit 0\necho "failed to read $CODEX_HOME/prof.md" >&2\nexit 1\n');
    chmodSync(join(bin, 'codex'), 0o755);
    process.env.PATH = [bin, PATH].join(delimiter);
    const { home, account, make } = setUp('refused');
    make();
    expect(() => checkSettingsLoad(home)).toThrow(`failed to read ${account}/prof.md`);
    process.env.PATH = PATH;
  });
});

test('only an agent home outside a synced folder, on a system with links, can have an account', () => {
  const { home } = setUp('refusal');
  expect(refusal(home, 'darwin')).toBeUndefined();
  expect(refusal(home, 'win32')).toContain('Windows');
  expect(refusal(join(ROOT, 'refusal'), 'darwin')).toContain('Usage');
  expect(refusal(homedir(), 'darwin')).toContain('Usage');
});
