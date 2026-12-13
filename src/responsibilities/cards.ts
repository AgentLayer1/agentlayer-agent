import { FOLDERS } from '@/config';
import { updateProposals } from '@/proposals/ledger';
import { settleLane, type ProposalInput } from '@/proposals/rules';
import type { Agreement } from '@/responsibilities/schema';
import { todayDate } from '@/shared/date';
import { pluginName } from '@/shared/naming';

const ROUTINE_SOURCE = 'routine:';

const setting = (agreement: Agreement, key: string): string => {
  const value = agreement.settings[key];
  return typeof value === 'string' ? value : '';
};

/**
 * The proposal a card job posts: its title and the prompt Start opens, from the job's settings (`<plugin>` named), keyed
 * to the day so a day never gets two.
 */
export const routineCard = (agreement: Agreement, now: Date): ProposalInput => ({
  source: `${ROUTINE_SOURCE}${agreement.name}:${todayDate(now)}`,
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

/**
 * Posts a card job's proposal, with no agent; the closing line its run is recorded by. Its newest card replaces one still
 * waiting from an earlier day, so an ignored card never piles up beside the next.
 */
export const postRoutineCard = (agreement: Agreement, now: Date): string => {
  const card = routineCard(agreement, now);
  const added = updateProposals((ledger) => {
    const next = settleLane(ledger, agreement.name, (proposal) => proposal.source.startsWith(ROUTINE_SOURCE), [card], now);
    const isNew = !ledger.proposals.some(({ source }) => source === card.source) && next.proposals.some(({ source }) => source === card.source);
    return { next, result: isNew };
  });
  return added ? `changed: Proposed "${card.title}"` : 'quiet: already proposed today';
};
