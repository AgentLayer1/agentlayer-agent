import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { dataDirOf } from '@/shared/naming';
import { isInside, resolvedPath } from '@/shared/paths';
import { shellQuoted } from '@/shared/shell-quote';

/** Where a home keeps every file the plugin copied before changing it, whichever folder the file came from. */
export const backupsOf = (home: string): string => join(dataDirOf(home), 'updates');

/** Makes a new folder for one change's copies, `<parent>/<name>-<local time>-<random>/`, never one already there. */
export const newBackup = (parent: string, name: string, now: Date = new Date()): string => {
  const stamp = now.toLocaleString('sv-SE').replace(/[-:]/g, '').replace(' ', '-');
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, `${name}-${stamp}-`));
};

export interface Backup {
  backup: string;
  /** One line for the operator's own terminal that puts every file back, for when no agent can start to do it. */
  restore: string;
}

/** Runs a write its copies were just made for; one that fails partway says how to undo it, since no report will. */
export const withUndo = <T>(copies: Backup | undefined, write: () => T): T => {
  try {
    return write();
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(copies ? `${why}\nSome files may have changed. To put them back: ${copies.restore}` : why);
  }
};

/**
 * Copies a home's files as they stand into a new folder: inside `into`, an upgrade's own backup folder, when that is one
 * of this home's wherever links lead, else beside the others. A file that isn't there yet is removed by `restore`.
 */
export const backUp = (home: string, name: string, files: string[], into?: string): Backup => {
  const all = backupsOf(home);
  const folder = into && resolve(into);
  const joins = folder && existsSync(folder) && isInside(resolvedPath(folder), resolvedPath(all));
  const backup = newBackup(joins ? folder : all, name);
  const steps = files.map((file) => {
    if (!existsSync(file)) {
      return `rm -f ${shellQuoted(file)}`;
    }
    const copy = join(backup, basename(file));
    copyFileSync(file, copy);
    return `cp -f ${shellQuoted(copy)} ${shellQuoted(file)}`;
  });
  return { backup, restore: `( ${steps.join(' && ')} )` };
};
