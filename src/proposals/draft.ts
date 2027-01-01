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

// A rule on a line of its own. Dashes right under a line of text make that line a heading instead.
const RULE = /(?:^|\n[ \t]*)\n[ \t]{0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*(?=\n|$)/;

/**
 * The part of a draft that is ready to use, for its card to show and copy: all of it, or what stands above its one rule,
 * under which a draft says what it rests on. '' when that isn't plain: a file with more rules, which could be parts of
 * the draft, one that isn't a draft, or one too long to read in a card. The card still links it.
 */
export const draftText = (path: string): string => {
  const file = draftIn(path);
  const [ready = '', ...others] = file ? splitFrontmatter(readFileSync(resolve(FOLDERS.HOME, file), 'utf-8')).body.split(RULE) : [];
  const text = ready.trim();
  return others.length <= 1 && text.length <= SHOWN_MAX ? text : '';
};
