/**
 * The file writes and deletes of `node:fs`, refusing one a link inside the home would send somewhere else. An agent's
 * sandbox keeps it from writing outside its home but not from making a link there, and this plugin's tools and hooks run
 * outside that sandbox, so a write that followed such a link would do what the sandbox refused.
 *
 * Code under `src/`, and the skill scripts run outside the sandbox, take these from here and never from `node:fs`
 * (home-files.test.ts). A path outside the home passes through. Close to a leaf, so the log and the settings can use it.
 */
import { readMergedSettings } from '@/home/settings-scope';
import { isRecord, stringsOf } from '@/shared/json-block';
import { PLUGIN_SOURCE_ROOT, ownDataDir, resolveEnv } from '@/shared/naming';
import { expandTilde, isInside } from '@/shared/paths';
import * as fs from 'node:fs';
import * as promises from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const MAX_LINKS = 40;

/** Where a write to `path` lands: every link followed, the last one too, and one whose target doesn't exist yet. */
const landing = (path: string, links = MAX_LINKS): string => {
  const parent = dirname(path);
  if (parent === path) {
    return path;
  }
  const at = join(landing(parent, links), basename(path));
  if (!fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return at;
  }
  if (links === 0) {
    throw new Error(`${path} goes through too many links.`);
  }
  return landing(resolve(dirname(at), fs.readlinkSync(at)), links - 1);
};

/** Where deleting or replacing `path` happens: the folder's links followed, the entry itself left as it is. */
const entryLanding = (path: string): string => join(landing(dirname(path)), basename(path));

const homeAbove = (path: string): string | undefined => {
  const parent = dirname(path);
  return ownDataDir(path) ? path : parent === path ? undefined : homeAbove(parent);
};

// The home as this process knows it and the brain's folders kept elsewhere, each also by its real path, then whichever
// home holds the path.
const rootOf = (path: string): string | undefined => {
  const named = ['AGENT_KNOWLEDGE', 'AGENT_PROJECTS', 'AGENT_REPORTS', 'AGENT_HOME']
    .flatMap((key) => resolveEnv(key) ?? [])
    .map((folder) => resolve(expandTilde(folder)))
    .flatMap((folder) => [folder, landing(folder)]);
  return named.find((folder) => isInside(path, folder)) ?? homeAbove(path);
};

// The folders the operator let the agent write beside its home.
const grantedBy = (home: string): string[] => {
  try {
    const { permissions, sandbox } = readMergedSettings(home).merged;
    const filesystem = isRecord(sandbox) ? sandbox.filesystem : undefined;
    return [
      ...stringsOf(isRecord(permissions) ? permissions.additionalDirectories : undefined),
      ...stringsOf(isRecord(filesystem) ? filesystem.allowWrite : undefined)
    ]
      .map(expandTilde)
      .filter((folder) => isAbsolute(folder) && !/[*?[\]{}]/.test(folder))
      .map((folder) => landing(folder));
  } catch {
    return [];
  }
};

// Operators keep these in a dotfiles repo, and the sandbox keeps the agent from making them links.
const SETTINGS: readonly string[] = [join('.claude', 'settings.json'), join('.claude', 'settings.local.json')];

// A hidden file or folder (`.git`, `.claude`, `.state/secrets`) is where the sandbox protects parts of a folder the
// agent can otherwise write.
const isHiddenIn = (folder: string, path: string): boolean =>
  relative(folder, path)
    .split(sep)
    .some((part) => part.startsWith('.'));

const assertLands = (path: string, at: string): void => {
  if (at === path) {
    return;
  }
  const root = rootOf(path);
  if (root === undefined) {
    return;
  }
  const real = landing(root);
  const asked = relative(root, path);
  if (relative(real, at) === asked || SETTINGS.includes(asked)) {
    return;
  }
  const home = resolveEnv('AGENT_HOME') ?? root;
  const folder = [real, ...grantedBy(home)].find((each) => isInside(at, each));
  if (folder === undefined || isHiddenIn(folder, at) || isInside(at, landing(PLUGIN_SOURCE_ROOT))) {
    throw new Error(
      `${path} is a link, or sits in one, that leads to ${at}, so nothing was changed. If you didn't make that link, ` +
        "remove it. If you did, move what it points at into the home, or add its folder to the home's " +
        'sandbox.filesystem.allowWrite.'
    );
  }
};

/** Throws when writing `path` would follow a link out of the home, or into a protected part of it; else returns it. */
export const writable = (path: string): string => {
  const full = resolve(path);
  assertLands(full, landing(full));
  return path;
};

/** As `writable`, for deleting or replacing `path`, which leaves a link's target alone. */
const replaceable = (path: string): string => {
  const full = resolve(path);
  assertLands(full, entryLanding(full));
  return path;
};

type Content = string | NodeJS.ArrayBufferView;

// An exclusive create fails on a link instead of following it, and its callers read that failure.
const checked = (path: string, options?: fs.WriteFileOptions): string =>
  isRecord(options) && options.flag === 'wx' ? replaceable(path) : writable(path);

export const writeFileSync = (path: string, content: Content, options?: fs.WriteFileOptions): void =>
  fs.writeFileSync(checked(path, options), content, options);

export const appendFileSync = (path: string, content: string | Uint8Array, options?: fs.WriteFileOptions): void =>
  fs.appendFileSync(writable(path), content, options);

export const copyFileSync = (from: string, to: string, mode?: number): void => fs.copyFileSync(from, writable(to), mode);

export const cpSync = (from: string, to: string, options?: fs.CopySyncOptions): void =>
  fs.cpSync(from, writable(to), options);

export const mkdirSync = (path: string, options?: fs.MakeDirectoryOptions): string | undefined =>
  fs.mkdirSync(writable(path), options);

export const mkdtempSync = (prefix: string): string => fs.mkdtempSync(writable(prefix));

export const symlinkSync = (target: string, path: string, type?: fs.symlink.Type): void =>
  fs.symlinkSync(target, replaceable(path), type);

export const renameSync = (from: string, to: string): void => fs.renameSync(replaceable(from), replaceable(to));

export const rmSync = (path: string, options?: fs.RmOptions): void => fs.rmSync(replaceable(path), options);

export const rmdirSync = (path: string): void => fs.rmdirSync(replaceable(path));

export const unlinkSync = (path: string): void => fs.unlinkSync(replaceable(path));

export const writeFile = async (path: string, content: Content, options?: fs.WriteFileOptions): Promise<void> =>
  promises.writeFile(checked(path, options), content, options);

export const appendFile = async (path: string, content: string | Uint8Array, options?: fs.WriteFileOptions): Promise<void> =>
  promises.appendFile(writable(path), content, options);

export const copyFile = async (from: string, to: string): Promise<void> => promises.copyFile(from, writable(to));

export const truncate = async (path: string, length?: number): Promise<void> => promises.truncate(writable(path), length);

export const link = async (from: string, to: string): Promise<void> => promises.link(from, replaceable(to));

export const mkdir = async (path: string, options?: fs.MakeDirectoryOptions): Promise<string | undefined> =>
  promises.mkdir(writable(path), options);

export const rename = async (from: string, to: string): Promise<void> =>
  promises.rename(replaceable(from), replaceable(to));

export const rm = async (path: string, options?: fs.RmOptions): Promise<void> => promises.rm(replaceable(path), options);

export const unlink = async (path: string): Promise<void> => promises.unlink(replaceable(path));
