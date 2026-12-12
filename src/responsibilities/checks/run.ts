import { updateProposals } from '@/proposals/ledger';
import { swapProposals, type ProposalInput } from '@/proposals/rules';
import type { Agreement } from '@/responsibilities/schema';
import type { CheckName } from './names';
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

export interface CheckContext {
  readonly now: Date;
  readonly job: Agreement;
}

export type Check = (context: CheckContext) => Promise<CheckResult>;

const checkName = (agreement: Agreement): CheckName | undefined => {
  const name = agreement.settings.check;
  return Object.keys(CHECKS).find((known): known is CheckName => known === name);
};

/**
 * Runs a check job's code and settles its cards in one change to the deck: posts what it found and retires its waiting
 * cards that no longer hold. Returns the closing line its claim ends with; a throw lets the claim go for the next tick.
 */
export const runCheck = async (agreement: Agreement, now: Date): Promise<string> => {
  const name = checkName(agreement);
  if (!name) {
    return `error: no check named "${String(agreement.settings.check)}"`;
  }
  const found = await CHECKS[name]({ now, job: agreement });
  const { keep } = found;
  const holds = (source: string): boolean => keep === 'all' || keep.includes(source) || found.post.some((card) => card.source === source);
  updateProposals((ledger) => {
    const stale = ledger.proposals
      .filter((card) => card.responsibility === agreement.name && card.state === 'waiting' && !holds(card.source))
      .map(({ id }) => ({ id, reason: 'no longer holds' }));
    return { next: swapProposals(ledger, found.post, stale, now, agreement.name).ledger, result: undefined };
  });
  return found.line;
};
