/**
 * What earlier releases left in a home's `.state/`: files nothing reads any more, and backups of the home's own files past
 * the newest ten. Every upgrade clears them, not one release's migration, since a session still on old code can write a
 * retired file back after it. Anything not named here stays, and paths are relative to the home.
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { backupsOf } from '@/home/backups';
import { DAY_MS } from '@/shared/date';
import { rmSync } from '@/shared/home-files';
import { ownDataDir, RUNTIME_DIR } from '@/shared/naming';

export interface Leftovers {
  retired: string[];
  backups: string[];
}

export interface Clearing extends Leftovers {
  failed: { path: string; problem: string }[];
}

export const BACKUPS_KEPT = 10;
const MARKER_KEPT_MS = 7 * DAY_MS;

// None of these follows a link: one in `.state/` leads to something that isn't a leftover.
const statOf = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const isFile = (path: string): boolean => statOf(path)?.isFile() === true;
const isFolder = (path: string): boolean => statOf(path)?.isDirectory() === true;

const holdsOnly = (folder: string, name: string): boolean =>
  isFolder(folder) && readdirSync(folder).every((entry) => entry === name || entry === '.DS_Store');

/**
 * The folder 1.4.0 put at a deck's old path, which makes a session still on 1.3 fail at its next write. It stays a week,
 * so it outlives the sessions it is there for.
 */
const isOldMarker = (path: string): boolean => {
  const note = join(path, 'MOVED');
  return (
    holdsOnly(path, 'MOVED') &&
    isFile(note) &&
    readFileSync(note, 'utf-8').startsWith('moved to .state/ledger/') &&
    Date.now() - lstatSync(note).mtimeMs > MARKER_KEPT_MS
  );
};

export const RETIRED: readonly { path: string; isOurs: (path: string) => boolean }[] = [
  { path: join(RUNTIME_DIR, 'proposals.json'), isOurs: isOldMarker },
  { path: join(RUNTIME_DIR, 'notes.json'), isOurs: isOldMarker },
  { path: join(RUNTIME_DIR, 'notices.json'), isOurs: isOldMarker },
  { path: join(RUNTIME_DIR, 'work.json'), isOurs: isFile },
  { path: join(RUNTIME_DIR, 'cache', 'activity.json'), isOurs: isFile },
  { path: join(RUNTIME_DIR, 'live', 'cmux'), isOurs: (path) => holdsOnly(path, 'console.json') },
  // Settings to paste into the operator's own Codex config, which an agent never needed.
  {
    path: join(RUNTIME_DIR, 'updates', 'codex-user-config.md'),
    isOurs: (path) => isFile(path) && readFileSync(path, 'utf-8').startsWith('# Codex user settings for ')
  }
];

// Only the kinds that copy the home's own files. `agent-command-…` and `cmux-…` hold the operator's, from outside it,
// which nothing else keeps a copy of.
const HOME_BACKUP = /^(?:(?:init|\d+\.\d+\.\d+)-to-\d+\.\d+\.\d+|baseline|codex|registration)-(\d{8}-\d{6})(?:-\w{6})?$/;

const madeAt = (name: string): string => HOME_BACKUP.exec(name)?.[1] ?? '';

const oldBackups = (folder: string): string[] =>
  (isFolder(folder) ? readdirSync(folder) : [])
    .filter((name) => HOME_BACKUP.test(name) && isFolder(join(folder, name)))
    .sort((first, second) => madeAt(second).localeCompare(madeAt(first)))
    .slice(BACKUPS_KEPT)
    .map((name) => join(folder, name));

// What can't be read can't be told from the operator's own, so it stays.
const orIfUnreadable = <T>(read: () => T, otherwise: T): T => {
  try {
    return read();
  } catch {
    return otherwise;
  }
};

/** Reads only, and finds nothing in a folder that isn't this agent's home. */
export const findLeftovers = (home: string): Leftovers => {
  if (!ownDataDir(home)) {
    return { retired: [], backups: [] };
  }
  const isLeftover = ({ path, isOurs }: (typeof RETIRED)[number]): boolean =>
    isFolder(dirname(join(home, path))) && isOurs(join(home, path));
  return {
    retired: RETIRED.filter((entry) => orIfUnreadable(() => isLeftover(entry), false)).map(({ path }) => path),
    backups: orIfUnreadable(() => oldBackups(backupsOf(home)), []).map((path) => relative(home, path))
  };
};

/** Deletes what `findLeftovers` finds now. One that can't be deleted is reported, and the rest still go. */
export const clearLeftovers = (home: string): Clearing => {
  const { retired, backups } = findLeftovers(home);
  const failed = [...retired, ...backups].flatMap((path) => {
    try {
      rmSync(join(home, path), { recursive: true, force: true });
      return [];
    } catch (err) {
      return [{ path, problem: err instanceof Error ? err.message : String(err) }];
    }
  });
  const isGone = (path: string): boolean => failed.every((failure) => failure.path !== path);
  return { retired: retired.filter(isGone), backups: backups.filter(isGone), failed };
};
