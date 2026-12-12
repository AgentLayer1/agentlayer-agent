import { updateProposals } from '@/proposals/ledger';
import { swapProposals, type ProposalInput } from '@/proposals/rules';
import type { Agreement } from '@/responsibilities/schema';
import { CHECK_NAMES, type CheckName } from './names';
import { CHECKS } from './registry';

/**
 * What a check found: its closing line (`quiet: …` or `changed: …`), the cards to post, and the sources of the cards
 * still true, so its waiting cards outside them retire. `all` keeps every card, for a check that couldn't look.
 */
export interface CheckResult {
  readonly line: string;
  readonly post: readonly ProposalInput[];
  readonly keep: readonly string[] | 'all';
}

export type Check = () => Promise<CheckResult>;

// The longest a check may take: the runner gives a whole tick two minutes, and checks run side by side.
const CHECK_BUDGET_MS = 45_000;

const OVER_BUDGET: CheckResult = {
  line: `quiet: took longer than ${CHECK_BUDGET_MS / 1000}s, so it waits for its next run`,
  post: [],
  keep: 'all'
};

const checkName = (agreement: Agreement): CheckName | undefined =>
  CHECK_NAMES.find((known) => known === agreement.settings.check);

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
 * Runs a check job's code and settles its cards in one change to the deck: posts what it found and retires its waiting
 * cards that no longer hold. Never throws: a check that fails, or whose cards can't be saved, ends its run on an error
 * line, which reaches the operator and waits for the job's next run rather than retrying every tick.
 */
export const runCheck = async (agreement: Agreement, now: Date): Promise<string> => {
  const name = checkName(agreement);
  if (!name) {
    return `error: no check named "${String(agreement.settings.check)}"`;
  }
  try {
    const found = await withinBudget(CHECKS[name]());
    const { keep } = found;
    const holds = (source: string): boolean =>
      keep === 'all' || keep.includes(source) || found.post.some((card) => card.source === source);
    updateProposals((ledger) => {
      const stale = ledger.proposals
        .filter((card) => card.responsibility === agreement.name && card.state === 'waiting' && !holds(card.source))
        .map(({ id }) => ({ id, reason: 'no longer holds' }));
      return { next: swapProposals(ledger, found.post, stale, now, agreement.name).ledger, result: undefined };
    });
    return found.line;
  } catch (error) {
    return `error: ${message(error)}`;
  }
};
