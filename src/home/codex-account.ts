/**
 * An agent's own Codex account: a Codex folder with its sign-in and sessions, and links to the operator's settings
 * (`codex-setup.ts` makes them). It sits in the local state directory, since Codex keeps open databases in it that a
 * synced home would copy. The folder names its home, and that record is the only one: the `agent` shell command finds the
 * folder by it too, so no path comes from a file the agent can write.
 */
import { localStateRoot, pathName } from '@/home/local-state';
import { canonicalPath } from '@/shared/paths';
import { listDirs, readTextIfExists } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SUFFIX = '.codex';
const HOME_RECORD = 'agent-home';

export interface CodexAccount {
  folder: string;
  /** The home it belongs to, which may be gone; undefined once the account was taken off, its sessions kept. */
  home: string | undefined;
}

export const isCodexAccount = (folder: string): boolean => existsSync(join(folder, HOME_RECORD));

/** Every agent's account in the plugin's local state folder. */
export const codexAccounts = (stateRoot: string): CodexAccount[] =>
  listDirs(stateRoot)
    .filter((name) => name.endsWith(SUFFIX))
    .map((name) => join(stateRoot, name))
    .map((folder) => ({ folder, home: readTextIfExists(join(folder, HOME_RECORD)).trim() || undefined }));

/** The home's own account folder; undefined when it runs Codex on the operator's. */
export const codexAccountOf = (home: string, userHome: string = homedir()): string | undefined =>
  codexAccounts(localStateRoot(userHome)).find((account) => account.home === canonicalPath(home))?.folder;

/** Makes the home's account folder, or gives back the one it has; one taken off before is used again. */
export const claimCodexAccount = (home: string, userHome: string = homedir()): string => {
  const stem = join(localStateRoot(userHome), pathName(home, userHome));
  const free = (attempt: number): string => {
    const folder = `${stem}${attempt === 1 ? '' : `-${attempt}`}${SUFFIX}`;
    return isCodexAccount(folder) ? free(attempt + 1) : folder;
  };
  const folder = codexAccountOf(home, userHome) ?? free(1);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileAtomic(join(folder, HOME_RECORD), `${canonicalPath(home)}\n`, 0o600);
  return folder;
};

/** Signs an account out. Where there is no keychain the sign-in is in a file, and Codex signs out only where it is told to look. */
export const signOutCommand = (folder: string): string[] => [
  'codex',
  '-c',
  `cli_auth_credentials_store=${existsSync(join(folder, 'auth.json')) ? 'file' : 'auto'}`,
  'logout'
];

/** Takes the account off its home; the folder stays, with its sessions. */
export const releaseCodexAccount = (folder: string): void => rmSync(join(folder, HOME_RECORD));
