import { cardTasks } from '@/proposals/card-tasks';
import { updateProposals } from '@/proposals/ledger';
import { sweepDeck } from '@/proposals/rules';
import { askAboutTrial } from '@/responsibilities/cards';
import { kindOf } from '@/responsibilities/kinds';
import { jobOf, type JobBook } from '@/responsibilities/ledger';
import type { Agreement } from '@/responsibilities/schema';

/**
 * The deck's upkeep, once an interval: cards whose task closed and those left unanswered for a week go, and each pilot
 * whose trial is over is asked about. The task files are read before the deck's lease, which allows no slow work inside it.
 */
export const sweepCards = (agreements: readonly Agreement[], book: JobBook, now: Date): void => {
  const taskOf = cardTasks(now);
  const keepsOwn = (job: string): boolean => agreements.some((agreement) => agreement.name === job && kindOf(agreement).postsCard);
  updateProposals((ledger) => ({
    next: agreements.reduce(
      (deck, agreement) => askAboutTrial(deck, agreement, jobOf(book, agreement.name), now),
      sweepDeck(ledger, taskOf, keepsOwn, now)
    ),
    result: undefined
  }));
};
