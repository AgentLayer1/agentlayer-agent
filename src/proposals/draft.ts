import { FOLDERS } from '@/config';
import { splitFrontmatter } from '@/knowledge/utils';
import { isInside } from '@/shared/paths';
import { readFileSync, realpathSync, statSync } from 'node:fs';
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

// A card shows a message or a page; anything longer is for its own window.
const SHOWN_MAX = 4000;

/**
 * The part of a draft that is ready to use, for its card to show and copy: what stands above the first rule, under which
 * a draft says what it rests on. '' for a file that isn't a draft, or is too long to read in a card.
 */
export const draftText = (path: string): string => {
  const file = draftIn(path);
  const [ready = ''] = file ? splitFrontmatter(readFileSync(resolve(FOLDERS.HOME, file), 'utf-8')).body.split(/^---\s*$/m) : [];
  const text = ready.trim();
  return text.length <= SHOWN_MAX ? text : '';
};
