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

const SHOWN_MAX = 4000;

// The line its writer ends a draft with, above what it rests on (proposals.md). Nothing else says where a draft ends: a
// rule can be part of the message, and notes can stand under anything.
const END = /^<!-- notes -->[ \t]*$/m;

/**
 * The part of a draft that is ready to use, for its card to show and copy: what stands above its end line. '' for one
 * without that line or with two, a file that isn't a draft, or one too long to read in a card. The card still links it.
 */
export const draftText = (path: string): string => {
  const file = draftIn(path);
  const [ready = '', ...others] = file ? splitFrontmatter(readFileSync(resolve(FOLDERS.HOME, file), 'utf-8')).body.split(END) : [];
  const text = ready.trim();
  return others.length === 1 && text.length <= SHOWN_MAX ? text : '';
};
