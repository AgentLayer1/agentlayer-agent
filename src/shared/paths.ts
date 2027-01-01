/**
 * Path helpers with no dependencies but the standard library.
 *
 * Deliberately a leaf: `config.ts`, `shared/env.ts`, and `shared/utils.ts` all need tilde
 * expansion, and every other home for it creates an import cycle (config imports env; utils
 * imports config). Three copies of the same three lines used to live in those files, and they
 * had already drifted — two handled `~/foo` but not a bare `~`.
 */
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** `path` when nothing is there, else the first free `name-2.ext`, `name-3.ext`, … beside it. */
export const unusedPath = (path: string, attempt = 1): string => {
  const extension = extname(path);
  const candidate = attempt === 1 ? path : join(dirname(path), `${basename(path, extension)}-${attempt}${extension}`);
  return existsSync(candidate) ? unusedPath(path, attempt + 1) : candidate;
};

/** Git Bash and Cygwin spell C:\Users as /c/Users or /cygdrive/c/Users; Windows path APIs need the drive form. */
export const driveForm = (path: string): string => path.replace(/^\/(?:cygdrive\/)?([a-z])(?:\/|$)/i, '$1:/');

/** A path as `platform`'s file APIs take it: Git Bash's `/c/…` becomes `C:/…` on Windows; elsewhere it passes through. */
export const nativeForm = (path: string, platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32' ? driveForm(path) : path;

/** A Windows path in Claude Code's rule form, `C:\Users\ada` → `/c/Users/ada`; other paths pass through. */
export const claudeForm = (path: string): string =>
  path.replace(/\\/g, '/').replace(/^([a-z]):(?=\/|$)/i, (_drive, letter: string) => `/${letter.toLowerCase()}`);

/** A path as `platform` compares it: on Windows in rule form and lower case, since its file system ignores case. */
export const pathKey = (path: string, platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32' ? claudeForm(path).toLowerCase() : path;

/** Whether two paths name the same file on `platform`. */
export const samePath = (a: string, b: string, platform: NodeJS.Platform = process.platform): boolean =>
  pathKey(a, platform) === pathKey(b, platform);

/** A glob's leading folders, up to its first segment with a wildcard: `/a/b/**\/x` → `/a/b`; empty when it starts with one. */
export const fixedPrefix = (glob: string): string => {
  const segments = glob.split('/');
  const wild = segments.findIndex((segment) => /[*?[\]{}]/.test(segment));
  return (wild === -1 ? segments : segments.slice(0, wild)).join('/');
};

/** Expand `~` or `~/foo` to an absolute path under the user's home. Other paths pass through. */
export const expandTilde = (path: string): string => {
  if (path === '~') {
    return homedir();
  }
  return path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : path;
};

/** The file or folder a symlinked path points at (/tmp for /private/tmp); a path that doesn't exist stays as written. */
export const existingTarget = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** A path in full, with its symlinks resolved when it exists: how a folder is recorded and compared. */
export const canonicalPath = (path: string): string => existingTarget(resolve(path));

/** A path with its symlinks resolved through the longest part of it that exists and can be read. */
export const resolvedPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(resolvedPath(parent), basename(path));
  }
};

/** A glob with its fixed folders resolved, so a rule written through a symlink matches the resolved path it meets. */
export const resolvedGlob = (glob: string): string => {
  const fixed = fixedPrefix(glob);
  return fixed ? resolvedPath(fixed) + glob.slice(fixed.length) : glob;
};

/** Whether `path` is a file that really sits in `folder`: no link itself, nor reached through one that leads out. */
export const isOwnFile = (path: string, folder: string): boolean =>
  lstatSync(path, { throwIfNoEntry: false })?.isFile() === true && isInside(resolvedPath(path), resolvedPath(folder));

/** Whether `child` is `parent` or somewhere beneath it (lexical; resolve symlinks first when they matter). */
export const isInside = (child: string, parent: string, platform: NodeJS.Platform = process.platform): boolean => {
  if (platform === 'win32') {
    const [path, folder] = [pathKey(child, platform), pathKey(parent, platform).replace(/\/+$/, '')];
    return path === folder || path.startsWith(`${folder}/`);
  }
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};
