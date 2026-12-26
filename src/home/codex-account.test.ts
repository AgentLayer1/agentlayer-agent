import { afterAll, describe, expect, test } from 'bun:test';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activateCodexAccount,
  codexAccountFor,
  codexAccountOf,
  codexAccounts,
  codexAccountsRoot,
  linkOperatorSettings,
  releaseCodexAccount,
  signOutCommands
} from '@/home/codex-account';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'codex-account-of-')));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const claimCodexAccount = (home: string, user: string): string => {
  const folder = codexAccountFor(home, user);
  activateCodexAccount(folder);
  return folder;
};

const setUp = (name: string) => {
  const user = join(ROOT, name);
  const homeAt = (...parts: string[]): string => {
    const home = join(user, ...parts);
    mkdirSync(home, { recursive: true });
    return home;
  };
  return { user, homeAt, folder: (stem: string) => join(codexAccountsRoot(user), `${stem}.codex`) };
};

describe.skipIf(process.platform === 'win32')('codexAccountFor', () => {
  test('makes a folder named after the home, private to the operator, which only that home finds', () => {
    const { user, homeAt, folder } = setUp('new');
    const [nova, scout] = [homeAt('Documents', 'Agents', 'Nova'), homeAt('Documents', 'Agents', 'Scout')];
    expect(codexAccountOf(nova, user)).toBeUndefined();
    expect(claimCodexAccount(nova, user)).toBe(folder('Documents-Agents-Nova'));
    expect(claimCodexAccount(nova, user), 'again').toBe(folder('Documents-Agents-Nova'));
    expect(codexAccountOf(nova, user)).toBe(folder('Documents-Agents-Nova'));
    expect(codexAccountOf(scout, user)).toBeUndefined();
    expect(statSync(folder('Documents-Agents-Nova')).mode & 0o777).toBe(0o700);
  });

  test('two homes whose names read the same never share an account', () => {
    const { user, homeAt, folder } = setUp('same');
    const [first, second] = [homeAt('Agents', 'نوفا'), homeAt('Agents', 'سكاوت')];
    expect(claimCodexAccount(first, user)).toBe(folder('Agents--'));
    expect(claimCodexAccount(second, user)).toBe(folder('Agents---2'));
    expect(codexAccountOf(first, user)).toBe(folder('Agents--'));
    expect(
      codexAccounts(user)
        .map(({ home }) => home)
        .toSorted()
    ).toEqual([first, second].toSorted());
  });

  test('a copy of a home has no account, a home made again at the same place has its own back, and a moved one starts anew', () => {
    const { user, homeAt, folder } = setUp('places');
    const nova = homeAt('Nova');
    claimCodexAccount(nova, user);
    cpSync(nova, join(user, 'Copy'), { recursive: true });
    expect(codexAccountOf(join(user, 'Copy'), user)).toBeUndefined();
    renameSync(nova, join(user, 'Moved'));
    expect(codexAccountOf(join(user, 'Moved'), user)).toBeUndefined();
    expect(claimCodexAccount(join(user, 'Moved'), user)).toBe(folder('Moved'));
    homeAt('Nova');
    expect(codexAccountOf(nova, user)).toBe(folder('Nova'));
  });

  test('an account taken off its home waits for that home, whichever other home reads the same', () => {
    const { user, homeAt, folder } = setUp('released');
    const [slashed, dashed] = [homeAt('Team', 'Nova'), homeAt('Team-Nova')];
    mkdirSync(join(claimCodexAccount(slashed, user), 'sessions'));
    releaseCodexAccount(folder('Team-Nova'));
    expect(codexAccountOf(slashed, user)).toBeUndefined();
    expect(codexAccounts(user)).toEqual([{ folder: folder('Team-Nova'), home: slashed, inUse: false }]);
    expect(claimCodexAccount(dashed, user)).toBe(folder('Team-Nova-2'));
    expect(claimCodexAccount(slashed, user)).toBe(folder('Team-Nova'));
    expect(statSync(join(folder('Team-Nova'), 'sessions')).isDirectory()).toBe(true);
  });

  test('an account is not in use until its set-up says so', () => {
    const { user, homeAt, folder } = setUp('pending');
    const nova = homeAt('Nova');
    expect(codexAccountFor(nova, user)).toBe(folder('Nova'));
    expect(codexAccountOf(nova, user)).toBeUndefined();
    expect(codexAccountFor(nova, user), 'again').toBe(folder('Nova'));
  });

  test("a space at the end of a home's name is part of it, and a damaged record is no account and stops nobody", () => {
    const { user, homeAt, folder } = setUp('names');
    const [plain, spaced] = [homeAt('Nova'), homeAt('Nova ')];
    claimCodexAccount(spaced, user);
    expect(codexAccountOf(spaced, user)).toBe(folder('Nova-'));
    expect(codexAccountOf(plain, user)).toBeUndefined();
    mkdirSync(join(folder('Broken'), 'agent-home'), { recursive: true });
    mkdirSync(folder('Unknown'));
    expect(codexAccountOf(spaced, user)).toBe(folder('Nova-'));
    expect(codexAccounts(user).map((account) => account.folder)).toEqual([folder('Nova-')]);
  });

  test('signs out of the keychain first, and of a file only when there is one', () => {
    const { user, homeAt } = setUp('sign-out');
    const account = claimCodexAccount(homeAt('Nova'), user);
    const stores = (): (string | undefined)[] => signOutCommands(account).map(([, , store]) => store);
    expect(stores()).toEqual(['cli_auth_credentials_store=auto']);
    writeFileSync(join(account, 'auth.json'), '{}');
    expect(stores()).toEqual(['cli_auth_credentials_store=auto', 'cli_auth_credentials_store=file']);
  });
});

describe.skipIf(process.platform === 'win32')('linkOperatorSettings', () => {
  const folders = (name: string) => {
    const [account, first, second] = ['account', 'first', 'second'].map((dir) => join(ROOT, name, dir)) as [
      string,
      string,
      string
    ];
    [account, first, second].forEach((dir) => mkdirSync(dir, { recursive: true }));
    [first, second].forEach((dir) => writeFileSync(join(dir, 'config.toml'), ''));
    return { account, first, second };
  };

  test("follows the operator to another Codex folder whole, and leaves what isn't a setting of theirs", () => {
    const { account, first, second } = folders('moved');
    mkdirSync(join(first, 'rules'));
    symlinkSync('/gone', join(account, 'archive'));
    expect(linkOperatorSettings(account, first)).toEqual([]);
    expect(linkOperatorSettings(account, second)).toEqual([]);
    expect(readdirSync(account).toSorted()).toEqual(['archive', 'config.toml']);
    expect(readlinkSync(join(account, 'config.toml'))).toBe(join(second, 'config.toml'));
  });

  test('leaves the links as they were when the other folder is missing or not a folder', () => {
    const { account, first } = folders('unreadable');
    linkOperatorSettings(account, first);
    const file = join(ROOT, 'unreadable', 'file');
    writeFileSync(file, '');
    expect(() => linkOperatorSettings(account, file)).toThrow();
    expect(linkOperatorSettings(account, join(ROOT, 'unreadable', 'missing'))).toEqual([]);
    expect(readlinkSync(join(account, 'config.toml'))).toBe(join(first, 'config.toml'));
  });

  test('names a file made in the account, which stays, and never touches a folder linked to itself', () => {
    const { account, first } = folders('conflict');
    writeFileSync(join(account, 'config.toml'), '# made here');
    expect(linkOperatorSettings(account, first)).toEqual([expect.stringContaining(join(account, 'config.toml'))]);
    expect(readFileSync(join(account, 'config.toml'), 'utf-8')).toBe('# made here');
    const alias = join(ROOT, 'conflict', 'alias');
    symlinkSync(first, alias);
    symlinkSync('/gone', join(first, 'rules'));
    expect(linkOperatorSettings(first, alias)).toEqual([]);
    expect(readlinkSync(join(first, 'rules'))).toBe('/gone');
  });
});
