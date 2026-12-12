import { updateProposals } from '@/proposals/ledger';
import { settleLane, type ProposalInput } from '@/proposals/rules';
import type { Agreement } from '@/responsibilities/schema';
import { CHECK_NAMES } from './names';
import { CHECKS } from './registry';

/**
 * What a check found: a note saying it, the cards to post, and whether it looked at all. Its run's closing line is
 * `changed:` when it posts and `quiet:` when it doesn't; one that looked retires its cards no longer posted, and one
 * that couldn't look keeps every card.
 */
export interface CheckResult {
  readonly note: string;
  readonly post: readonly ProposalInput[];
  readonly looked: boolean;
}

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

/**
 * Runs a check job's code, the one its name names, and settles its cards in one change to the deck. Never throws: a
 * check that fails, or whose cards can't be saved, ends its run on an error line, which reaches the operator and waits
 * for the job's next run rather than retrying every tick.
 */
export const runCheck = async (agreement: Agreement, now: Date): Promise<string> => {
  const name = CHECK_NAMES.find((known) => known === agreement.name);
  if (!name) {
    return `error: the plugin ships no check named ${agreement.name}`;
  }
  try {
    const found = await withinBudget(CHECKS[name]());
    updateProposals((ledger) => ({
      next: settleLane(ledger, agreement.name, () => found.looked, found.post, now),
      result: undefined
    }));
    return `${found.post.length ? 'changed' : 'quiet'}: ${found.note}`;
  } catch (error) {
    return `error: ${message(error)}`;
  }
};
