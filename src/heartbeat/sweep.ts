import { cardTasks } from '@/proposals/card-tasks';
import { readProposalLedger, updateProposals } from '@/proposals/ledger';
import { sweepDeck } from '@/proposals/rules';
import { kindOf } from '@/responsibilities/kinds';
import type { Agreement } from '@/responsibilities/schema';

/**
 * Clears the deck of cards whose task closed and of those left unanswered for a week. The task files are read before
 * the deck's lease, which allows no slow work inside it.
 */
export const sweepCards = (byName: ReadonlyMap<string, Agreement>, now: Date): void => {
  if (!readProposalLedger().proposals.some(({ state }) => state === 'waiting')) {
    return;
  }
  const taskOf = cardTasks(now);
  const keepsOwn = (job: string): boolean => kindOf(byName.get(job) ?? {}).postsCard;
  updateProposals((ledger) => ({ next: sweepDeck(ledger, taskOf, keepsOwn, now), result: undefined }));
};
