import { FOLDERS } from '@/config';
import { splitFrontmatter } from '@/knowledge/utils';
import { listMarkdown, readText } from '@/shared/text';
import { resolve } from 'node:path';

/** A review or replies run the home has written: the pull request, the commit it read (as short as the report keeps it), and when. */
export interface SavedReview {
  readonly mode: 'review' | 'catch-up' | 'reply';
  readonly pr: number;
  readonly head: string;
  readonly at: string;
  /** Whether it found nothing to raise. */
  readonly clean: boolean;
}

const PR_REPORT = /-pr-\d+-/;
const MODES = ['review', 'catch-up', 'reply'] as const;
const SHA = /^[0-9a-f]{7,40}$/;

const isMode = (value: string): value is SavedReview['mode'] => MODES.some((mode) => mode === value);

const parseReview = (content: string): SavedReview | null => {
  const { frontmatter } = splitFrontmatter(content);
  const field = (key: string): string =>
    (new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(frontmatter)?.[1] ?? '').trim().replace(/^["']|["']$/g, '');
  const mode = field('mode');
  const pr = Number(field('pr'));
  const head = field('head');
  return isMode(mode) && pr > 0 && SHA.test(head)
    ? { mode, pr, head, at: field('created'), clean: field('status') === 'clean' }
    : null;
};

/** Every pull request report saved in `reports/reviews/`: the engineer skill's full reviews, catch-ups and replies. */
export const savedReviews = (): SavedReview[] => {
  const dir = resolve(FOLDERS.REPORTS, 'reviews');
  return listMarkdown(dir, (name) => !PR_REPORT.test(name))
    .map((name) => parseReview(readText(resolve(dir, name))))
    .filter((review) => review !== null);
};
