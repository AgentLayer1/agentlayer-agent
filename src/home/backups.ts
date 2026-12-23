import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { dataDirOf } from '@/shared/naming';

/** Where a home keeps every file the plugin copied before changing it, whichever folder the file came from. */
export const backupsOf = (home: string): string => join(dataDirOf(home), 'updates');

/** Makes a new folder for one change's copies, `<parent>/<name>-<stamp>-<random>/`, never one already there. */
export const newBackup = (parent: string, name: string, now: Date = new Date()): string => {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, `${name}-${stamp}-`));
};
