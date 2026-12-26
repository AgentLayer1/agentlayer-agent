import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { FOLDERS } from '@/config';
import { copyFileSync, mkdirSync } from '@/shared/home-files';
import { isInside } from '@/shared/paths';
import { readable } from '@/shared/readable';

/** A video's folder, resolved against the home; refused outside it. */
export const videoDir = (dir: string): string => {
  const home = FOLDERS.HOME;
  const path = resolve(home, dir);
  if (!isInside(path, home)) {
    throw new Error(`A video's folder has to be inside the agent's home (${home}); got ${path}.`);
  }
  return path;
};

/** Files under `folder` written at or after `since` (ms), newest last, so a step can say what it made. */
export const filesSince = (folder: string, since: number): string[] =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .map((path) => ({ path, at: statSync(path).mtimeMs }))
        .filter(({ at }) => at >= since)
        .toSorted((a, b) => a.at - b.at)
        .map(({ path }) => path)
    : [];

/** Copies each asset into the project's `assets/`, by its file name. */
export const copyAssets = (dir: string, assets: readonly string[]): string[] => {
  const target = join(dir, 'assets');
  mkdirSync(target, { recursive: true });
  return assets.map((asset) => {
    const copy = join(target, basename(asset));
    copyFileSync(readable(asset), copy);
    return copy;
  });
};
