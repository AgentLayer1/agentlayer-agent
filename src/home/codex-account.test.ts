import { afterAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claimCodexAccount,
  codexAccountOf,
  codexAccounts,
  releaseCodexAccount,
  signOutCommand
} from '@/home/codex-account';
import { localStateRoot } from '@/home/local-state';

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'codex-account-of-')));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const setUp = (name: string) => {
  const user = join(ROOT, name);
  const homeAt = (...parts: string[]): string => {
    const home = join(user, ...parts);
    mkdirSync(home, { recursive: true });
    return home;
  };
  return { user, homeAt, folder: (stem: string) => join(localStateRoot(user), `${stem}.codex`) };
};

// On Windows the state folder is the machine's own, whatever the user folder, and an account isn't offered there.
describe.skipIf(process.platform === 'win32')('claimCodexAccount', () => {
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
      codexAccounts(localStateRoot(user))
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

  test('an account taken off its home is no longer its, and setting it up again brings its sessions back', () => {
    const { user, homeAt, folder } = setUp('released');
    const nova = homeAt('Nova');
    mkdirSync(join(claimCodexAccount(nova, user), 'sessions'));
    expect(signOutCommand(folder('Nova'))).toContain('cli_auth_credentials_store=auto');
    writeFileSync(join(folder('Nova'), 'auth.json'), '{}');
    expect(signOutCommand(folder('Nova')), 'a sign-in kept in a file').toContain('cli_auth_credentials_store=file');
    releaseCodexAccount(folder('Nova'));
    expect(codexAccountOf(nova, user)).toBeUndefined();
    expect(codexAccounts(localStateRoot(user))).toEqual([{ folder: folder('Nova'), home: undefined }]);
    expect(claimCodexAccount(nova, user)).toBe(folder('Nova'));
    expect(statSync(join(folder('Nova'), 'sessions')).isDirectory()).toBe(true);
  });
});
