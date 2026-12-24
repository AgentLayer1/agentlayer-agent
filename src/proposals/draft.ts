import { FOLDERS } from '@/config';
import { isInside } from '@/shared/paths';
import { realpathSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';

/**
 * A card's draft as its path in the home, when it names a file that exists under `reports/drafts/`, links followed; ''
 * for anything else, so no card points Start at a file outside that folder.
 */
export const draftIn = (path: string): string => {
  try {
    const home = realpathSync(FOLDERS.HOME);
    const file = realpathSync(resolve(home, path));
    const drafts = resolve(realpathSync(FOLDERS.REPORTS), 'drafts');
    return isInside(file, drafts) && statSync(file).isFile() ? relative(home, file) : '';
  } catch {
    return '';
  }
};
