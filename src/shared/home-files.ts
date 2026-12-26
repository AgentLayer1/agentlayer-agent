/**
 * The file writes and deletes of `node:fs`, refusing one a link inside the home would send somewhere else. An agent's
 * sandbox keeps it from writing outside its home but not from making a link there, and this plugin's tools and hooks run
 * outside that sandbox, so a write that followed such a link would do what the sandbox refused.
 *
 * Everything the server, hooks and CLI run (`src/`, init's and upgrade's scripts, the browser flows) takes these from here
 * and never from `node:fs` (home-files.test.ts). A path outside the home passes through. Close to a leaf, so the log and the settings can use it.
 */
import { readMergedSettings } from '@/home/settings-scope';
import { grantedFoldersOf } from '@/home/work-roots';
import { isRecord } from '@/shared/json-block';
import { ownDataDir, resolveEnv } from '@/shared/naming';
import { expandTilde, isInside } from '@/shared/paths';
import * as fs from 'node:fs';
import * as promises from 'node:fs/promises';
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path';

const MAX_LINKS = 40;

const SEPARATOR = process.platform === 'win32' ? /[\\/]/ : /\//;

// One step at a time, as the system resolves a path: a `..` leaves the folder a link led to, not the one it was
// written in, so a path is never tidied as text first.
const walk = (at: string, steps: readonly string[], links: number): string => {
  const [step, ...rest] = steps;
  if (step === undefined) {
    return at;
  }
  if (step === '' || step === '.' || step === '..') {
    return walk(step === '..' ? dirname(at) : at, rest, links);
  }
  const next = join(at, step);
  if (!fs.lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return walk(next, rest, links);
  }
  if (links === 0) {
    throw new Error(`${next} goes through too many links.`);
  }
  const target = fs.readlinkSync(next);
  const { root } = parse(target);
  return walk(root || at, [...target.slice(root.length).split(SEPARATOR), ...rest], links - 1);
};

/** Where a write to `path` lands: every link followed, the last one too, and one whose target doesn't exist yet. */
const landing = (path: string): string => {
  const { root } = parse(path);
  return walk(root || process.cwd(), path.slice(root.length).split(SEPARATOR), MAX_LINKS);
};

/** Where deleting or replacing `path` happens: the folder's links followed, the entry itself left as it is. */
const entryLanding = (path: string): string => join(landing(dirname(path)), basename(path));

const homeAbove = (path: string): string | undefined => {
  const parent = dirname(path);
  return ownDataDir(path) ? path : parent === path ? undefined : homeAbove(parent);
};

interface Root {
  /** As the path asked for spells it. */
  spelled: string;
  real: string;
}

/** The home as this process knows it, and the folders of its brain kept elsewhere. */
const brainFolders = (): string[] =>
  ['AGENT_KNOWLEDGE', 'AGENT_PROJECTS', 'AGENT_REPORTS', 'AGENT_HOME']
    .flatMap((key) => resolveEnv(key) ?? [])
    .map((folder) => resolve(expandTilde(folder)));

// By either spelling, then whichever home holds the path.
const rootOf = (path: string): Root | undefined => {
  const named = brainFolders();
  const spelled = named.find((folder) => isInside(path, folder));
  const real = spelled === undefined ? named.map((folder) => landing(folder)).find((folder) => isInside(path, folder)) : undefined;
  const root = spelled ?? real ?? homeAbove(path);
  return root === undefined ? undefined : { spelled: root, real: real ?? landing(root) };
};

// Operators keep these in a dotfiles repo, and the sandbox keeps the agent from making them links.
const SETTINGS: readonly string[] = [join('.claude', 'settings.json'), join('.claude', 'settings.local.json')];

const PLUGIN_FOLDERS = ['.claude-plugin', '.codex-plugin', '.antigravity-plugin'];

// What the sandbox protects inside a folder the agent can otherwise write: hidden files and folders (`.git`, `.claude`,
// `.state/secrets`), and any plugin's, whose code runs outside the sandbox.
const isProtectedIn = (folder: string, path: string): boolean => {
  const parts = relative(folder, path).split(sep);
  return (
    parts.some((part) => part.startsWith('.')) ||
    parts.some((_, index) => PLUGIN_FOLDERS.some((name) => fs.existsSync(join(folder, ...parts.slice(0, index), name))))
  );
};

/** A link in the home led somewhere this plugin may not write, so nothing was changed. */
export class LinkRefused extends Error {}

const assertLands = (path: string, at: string): void => {
  if (at === path) {
    return;
  }
  const root = rootOf(path);
  if (root === undefined) {
    return;
  }
  const asked = relative(root.spelled, path);
  if (relative(root.real, at) === asked || SETTINGS.includes(asked)) {
    return;
  }
  const refusal = `${path} is a link, or sits in one, that leads to ${at}, so nothing was changed. If you didn't make that link, remove it.`;
  const home = resolveEnv('AGENT_HOME') ?? root.real;
  const folder = [root.real, ...[...brainFolders(), ...grantedFoldersOf(home, readMergedSettings(home).merged)].map(landing)].find(
    (each) => isInside(at, each)
  );
  if (folder === undefined) {
    throw new LinkRefused(
      `${refusal} If you did, move what it points at into the home, or add its folder to the home's sandbox.filesystem.allowWrite.`
    );
  }
  if (isProtectedIn(folder, at)) {
    throw new LinkRefused(`${refusal} A link may not lead into a hidden folder or a plugin's.`);
  }
};

/** Throws when writing `path` would follow a link out of the home, or into a protected part of it; else returns it. */
export const writable = (path: string): string => {
  assertLands(resolve(path), landing(path));
  return path;
};

/** As `writable`, for deleting or replacing `path`, which leaves a link's target alone. */
const replaceable = (path: string): string => {
  assertLands(resolve(path), entryLanding(path));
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
