/**
 * An agent's own Codex account: a Codex folder with its sign-in and sessions, and links to the operator's settings. It
 * sits outside the home, since Codex keeps open databases in it that a synced one would copy. One record in the folder names the home it belongs to, for good, and the record's own name says whether the account is in use. The
 * `agent` shell command finds the folder by it too, so no path comes from a file the agent can write.
 */
import { pathName } from '@/home/local-state';
import { mkdirSync, renameSync, rmSync, symlinkSync } from '@/shared/home-files';
import { pluginName } from '@/shared/naming';
import { canonicalPath, samePath } from '@/shared/paths';
import { listDirs, readTextIfExists } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import { existsSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const SUFFIX = '.codex';
const IN_USE = 'agent-home';
const NOT_IN_USE = 'agent-home.off';

/** Where the accounts sit, at one place under the user's folder on every system, so one set of rules blocks their sign-ins. */
export const codexAccountsRoot = (userHome: string): string => join(userHome, '.local', 'state', pluginName());

/** The files Codex keeps a sign-in in where it can't use the keychain, as the home's rules spell them. */
export const signInFiles = (userHome: string): string[] =>
  ['auth.json', '.credentials.json'].map((name) => join(codexAccountsRoot(userHome), `*${SUFFIX}`, name));

export interface CodexAccount {
  folder: string;
  /** The home it belongs to, which may be gone. */
  home: string;
  /** False until its set-up finishes, and once it was taken off its home, its sessions kept. */
  inUse: boolean;
}

const accountIn = (folder: string): CodexAccount | undefined => {
  try {
    const inUse = existsSync(join(folder, IN_USE));
    const home = readTextIfExists(join(folder, inUse ? IN_USE : NOT_IN_USE)).replace(/\n$/, '');
    return home ? { folder, home, inUse } : undefined;
  } catch {
    // One agent's damaged record never stops another agent's session.
    return undefined;
  }
};

export const isCodexAccount = (folder: string): boolean => accountIn(folder) !== undefined;

/** Every agent's account on this computer. */
export const codexAccounts = (userHome: string): CodexAccount[] =>
  listDirs(codexAccountsRoot(userHome))
    .filter((name) => name.endsWith(SUFFIX))
    .flatMap((name) => accountIn(join(codexAccountsRoot(userHome), name)) ?? []);

const accountsOf = (home: string, userHome: string): CodexAccount[] => {
  const place = canonicalPath(home);
  return codexAccounts(userHome).filter((account) => samePath(account.home, place));
};

/** The folder of the account the home runs Codex on; undefined when that is the operator's. */
export const codexAccountOf = (home: string, userHome: string = homedir()): string | undefined =>
  accountsOf(home, userHome).find(({ inUse }) => inUse)?.folder;

/** The home's account folder, made when it has none, and not in use until `activateCodexAccount`. */
export const codexAccountFor = (home: string, userHome: string = homedir()): string => {
  const [had] = accountsOf(home, userHome).toSorted((a, b) => Number(b.inUse) - Number(a.inUse));
  if (had) {
    return had.folder;
  }
  const stem = join(codexAccountsRoot(userHome), pathName(home, userHome));
  mkdirSync(dirname(stem), { recursive: true });
  // Making the folder is what claims its name, so two homes that read the same never get one folder.
  const make = (attempt: number): string => {
    const folder = `${stem}${attempt === 1 ? '' : `-${attempt}`}${SUFFIX}`;
    if (existsSync(folder)) {
      return make(attempt + 1);
    }
    mkdirSync(folder, { mode: 0o700 });
    return folder;
  };
  const folder = make(1);
  writeFileAtomic(join(folder, NOT_IN_USE), `${canonicalPath(home)}\n`, 0o600);
  return folder;
};

export const activateCodexAccount = (folder: string): void => {
  if (!existsSync(join(folder, IN_USE))) {
    renameSync(join(folder, NOT_IN_USE), join(folder, IN_USE));
  }
};

/** Takes the account off its home; the folder stays that home's, with its sessions. */
export const releaseCodexAccount = (folder: string): void => renameSync(join(folder, IN_USE), join(folder, NOT_IN_USE));

/**
 * What signs an account out, each tried until one works. The first clears the keychain and the file. Where there is no
 * keychain it fails and leaves the file, which the second clears.
 */
export const signOutCommands = (folder: string): string[][] =>
  ['auto', ...(existsSync(join(folder, 'auth.json')) ? ['file'] : [])].map((store) => [
    'codex',
    '-c',
    `cli_auth_credentials_store=${store}`,
    'logout'
  ]);

/** What of the operator's Codex folder is a setting of theirs, `<profile>.config.toml` included; the rest is Codex's own data. */
const OPERATOR_SETTINGS =
  /^(agents|hooks\.json|plugins|prompts|rules|skills|themes|AGENTS(\.override)?\.md|(.+\.)?config\.toml)$/;

const linkedTo = (path: string): string | undefined => {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
};

/** A junction needs no right of its own on Windows; a link to a file does, which Developer Mode gives. */
const link = (target: string, path: string): void => {
  try {
    symlinkSync(target, path, statSync(target).isDirectory() ? 'junction' : 'file');
  } catch (err) {
    if (process.platform === 'win32' && err instanceof Error && 'code' in err && err.code === 'EPERM') {
      throw new Error(
        "Windows didn't let your Codex settings be linked for this agent. Turn on Developer Mode (start ms-settings:developers opens its page), then run this again."
      );
    }
    throw err;
  }
};

/**
 * Links the operator's own Codex settings, all from `operatorDir`, into an account folder, so they stay in effect and a
 * setting they add later arrives on the next run. Returns a note for each one a real file in the account keeps out.
 */
export const linkOperatorSettings = (folder: string, operatorDir: string): string[] => {
  if (!existsSync(operatorDir) || canonicalPath(operatorDir) === canonicalPath(folder)) {
    return [];
  }
  // Read before anything changes, so a folder that can't be read leaves the links as they were.
  const theirs = readdirSync(operatorDir).filter(
    (name) => OPERATOR_SETTINGS.test(name) && existsSync(join(operatorDir, name))
  );
  readdirSync(folder)
    .filter((name) => OPERATOR_SETTINGS.test(name) && !theirs.includes(name) && linkedTo(join(folder, name)))
    .forEach((name) => rmSync(join(folder, name)));
  return theirs.flatMap((name) => {
    const [target, path] = [join(operatorDir, name), join(folder, name)];
    const now = linkedTo(path);
    if (now === undefined && existsSync(path)) {
      return [`${path} was made there, so yours isn't used by this agent: move it away and run this again`];
    }
    if (now === undefined || !samePath(now, target)) {
      rmSync(path, { force: true });
      link(target, path);
    }
    return [];
  });
};
