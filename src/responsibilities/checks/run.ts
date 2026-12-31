import type { EndedPr } from '@/github/ended';
import { isShown } from '@/messages/choices';
import { subjectsIn } from '@/messages/subject';
import { updateProposals, type Proposal } from '@/proposals/ledger';
import { settleLane, type ProposalInput } from '@/proposals/rules';
import type { Agreement } from '@/responsibilities/schema';
import { isoMs } from '@/shared/date';
import { countOf } from '@/shared/utils';
import { clearEnded } from './ended';
import { CHECKS, isCheckName } from './registry';

/**
 * What a check found: a note saying it, the cards to post, and whether it looked at all. Its run's closing line is
 * `changed:` when a card joins the deck, else `quiet:`, as when a push alone swaps the card a pull request has on show; one
 * that looked retires its cards no longer posted, and one that couldn't look keeps every card.
 */
export interface CheckResult {
  readonly note: string;
  readonly post: readonly ProposalInput[];
  readonly looked: boolean;
  /** The card sources, by prefix, of the parts it couldn't read (a repo GitHub didn't answer for); their cards stay. */
  readonly unread?: readonly string[];
  /** The pull requests it saw had merged or closed, for `clearEnded`. */
  readonly ended?: readonly EndedPr[];
}

/** Whether a check's run settles the card from `source`: it looked, and read the part that card is about. */
export const settles = ({ looked, unread = [] }: CheckResult, source: string): boolean =>
  looked && !unread.some((prefix) => source.startsWith(prefix));

export type Check = () => Promise<CheckResult>;

// The longest a check may take: the runner gives a whole tick two minutes, and checks run side by side.
const CHECK_BUDGET_MS = 45_000;

const OVER_BUDGET: CheckResult = {
  note: `took longer than ${CHECK_BUDGET_MS / 1000}s, so it waits for its next run`,
  post: [],
  looked: false
};

const message = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? '';

// The check, or OVER_BUDGET once its time is spent; what it was waiting on finishes or dies with the process.
const withinBudget = async (check: Promise<CheckResult>): Promise<CheckResult> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const spent = new Promise<CheckResult>((resolve) => {
    timer = setTimeout(() => resolve(OVER_BUDGET), CHECK_BUDGET_MS);
  });
  try {
    return await Promise.race([check, spent]);
  } finally {
    clearTimeout(timer);
  }
};

// The pull request a card is about, '' for any other card.
const prOf = subjectsIn([]);

/**
 * Runs a check job's code, the one its name names (or `check`, for a test), and settles its cards in one change to the
 * deck. Never throws: a check that fails, or whose cards can't be saved, ends its run on an error line, which reaches the
 * operator and waits for the job's next run rather than retrying every tick.
 */
export const runCheck = async (agreement: Agreement, now: Date, check?: Check): Promise<string> => {
  const { name } = agreement;
  if (!isCheckName(name)) {
    return `error: the plugin ships no check named ${name}`;
  }
  try {
    const found = await withinBudget((check ?? CHECKS[name])());
    const news = updateProposals((ledger) => {
      const next = settleLane(ledger, name, ({ source }) => settles(found, source), found.post, now);
      const before = new Set(ledger.proposals.map(({ id }) => id));
      const newsAt = new Map(found.post.map((card) => [card.source, isoMs(card.newsAt ?? '')]));
      const onShow = ledger.proposals.filter(
        ({ responsibility, state, laterUntil }) =>
          responsibility === name && state === 'waiting' && isShown(laterUntil, now.getTime())
      );
      const isPush = (card: Proposal): boolean =>
        prOf(card) !== '' &&
        onShow.some((last) => prOf(last) === prOf(card) && isoMs(last.createdAt) >= (newsAt.get(card.source) ?? 0));
      return { next, result: next.proposals.filter((card) => !before.has(card.id) && !isPush(card)) };
    });
    if (found.ended?.length) {
      clearEnded(found.ended, now);
    }
    if (!news.length) {
      return `quiet: ${found.note}`;
    }
    return `changed: ${news.length === 1 ? news[0].title : countOf(news.length, 'new card')}; ${found.note}`;
  } catch (error) {
    return `error: ${message(error)}`;
  }
};
