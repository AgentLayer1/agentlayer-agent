import { FOLDERS } from '@/config';
import { updateProposals } from '@/proposals/ledger';
import { addProposals, type ProposalInput } from '@/proposals/rules';
import type { Agreement } from '@/responsibilities/schema';
import { todayDate } from '@/shared/date';
import { pluginName } from '@/shared/naming';

const setting = (agreement: Agreement, key: string): string => {
  const value = agreement.settings[key];
  return typeof value === 'string' ? value : '';
};

/**
 * The proposal a card job posts: its title and the prompt Start opens, from the job's settings (`<plugin>` named), keyed
 * to the day so a day never gets two.
 */
export const routineCard = (agreement: Agreement, now: Date): ProposalInput => ({
  source: `routine:${agreement.name}:${todayDate(now)}`,
  title: setting(agreement, 'card'),
  trigger: agreement.scheduleText || agreement.schedule,
  quote: '',
  detail: agreement.owns,
  reach: 'Opens the session; nothing runs until you start it.',
  estimate: setting(agreement, 'estimate'),
  due: '',
  folder: FOLDERS.HOME,
  prompt: setting(agreement, 'prompt').replaceAll('<plugin>', pluginName())
});

/** Posts a card job's proposal, with no agent; the closing line its run is recorded by. */
export const postRoutineCard = (agreement: Agreement, now: Date): string => {
  const card = routineCard(agreement, now);
  const result = updateProposals((ledger) => {
    const proposed = addProposals(ledger, [card], now, agreement.name);
    return { next: proposed.added.length > 0 ? proposed.ledger : ledger, result: proposed };
  });
  if (result.added.length > 0) {
    return `changed: Proposed "${card.title}"`;
  }
  return `quiet: ${result.refused[0]?.reason ?? 'already proposed'}`;
};
