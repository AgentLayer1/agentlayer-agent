import { FOLDERS } from '@/config';
import { splitFrontmatter } from '@/knowledge/utils';
import { listMarkdown, readText } from '@/shared/text';
import { resolve } from 'node:path';

/** A review the home has written: the pull request, the commit it read (as short as the report keeps it), and when. */
export interface SavedReview {
  readonly pr: number;
  readonly head: string;
  readonly at: string;
  /** Whether it found nothing to raise. */
  readonly clean: boolean;
}

const PR_REPORT = /-pr-\d+-/;
const MODES = ['review', 'catch-up'];
const SHA = /^[0-9a-f]{7,40}$/;

const parseReview = (content: string): SavedReview | null => {
  const { frontmatter } = splitFrontmatter(content);
  const field = (key: string): string =>
    (new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(frontmatter)?.[1] ?? '').trim().replace(/^["']|["']$/g, '');
  const review = { pr: Number(field('pr')), head: field('head'), at: field('created'), clean: field('status') === 'clean' };
  return MODES.includes(field('mode')) && review.pr > 0 && SHA.test(review.head) ? review : null;
};

/** Every pull request review saved in `reports/reviews/`, the engineer skill's full ones and its catch-ups. */
export const savedReviews = (): SavedReview[] => {
  const dir = resolve(FOLDERS.REPORTS, 'reviews');
  return listMarkdown(dir, (name) => !PR_REPORT.test(name))
    .map((name) => parseReview(readText(resolve(dir, name))))
    .filter((review) => review !== null);
};
