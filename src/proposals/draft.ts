import { FOLDERS } from '@/config';
import { realpathSync, statSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

/**
 * A card's draft as its path in the home, when it names a file that exists under `reports/drafts/`, links followed; ''
 * for anything else, so no card points Start at a file outside that folder.
 */
export const draftIn = (path: string): string => {
  try {
    const home = realpathSync(FOLDERS.HOME);
    const file = realpathSync(resolve(home, path));
    return file.startsWith(resolve(realpathSync(FOLDERS.REPORTS), 'drafts') + sep) && statSync(file).isFile() ? relative(home, file) : '';
  } catch {
    return '';
  }
};
