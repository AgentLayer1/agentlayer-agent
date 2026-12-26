import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { copyFileSync, mkdirSync, mkdtempSync } from '@/shared/home-files';
import { dataDirOf } from '@/shared/naming';
import { shellQuoted } from '@/shared/shell-quote';

/** Where a home keeps every file the plugin copied before changing it, whichever folder the file came from. */
export const backupsOf = (home: string): string => join(dataDirOf(home), 'updates');

/** Makes a new folder for one change's copies, `<parent>/<name>-<local time>-<random>/`, never one already there. */
export const newBackup = (parent: string, name: string, now: Date = new Date()): string => {
  const stamp = now.toLocaleString('sv-SE').replace(/[-:]/g, '').replace(' ', '-');
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, `${name}-${stamp}-`));
};

/**
 * Copies a home's files as they stand into a new folder of its backups. Returns one line for the operator's own terminal
 * that puts every one back, for when no agent can start to do it; a file that isn't there yet is removed again.
 */
export const backUp = (home: string, name: string, files: string[]): string => {
  const folder = newBackup(backupsOf(home), name);
  const steps = files.map((file) => {
    if (!existsSync(file)) {
      return `rm -f ${shellQuoted(file)}`;
    }
    const copy = join(folder, basename(file));
    copyFileSync(file, copy);
    return `cp -f ${shellQuoted(copy)} ${shellQuoted(file)}`;
  });
  return `( ${steps.join(' && ')} )`;
};

/** Runs a write after `backUp`; one that fails partway says how to undo it, since no report will. */
export const withUndo = <T>(restore: string | undefined, write: () => T): T => {
  try {
    return write();
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new Error(restore ? `${why}\nSome files may have changed. To put them back: ${restore}` : why);
  }
};
