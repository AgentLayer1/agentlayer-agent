import { FOLDERS } from '@/config';
import { updateProposals } from '@/proposals/ledger';
import { isRunCard, settleLane, type ProposalInput } from '@/proposals/rules';
import { OUTCOME, type ResponsibilityState } from '@/responsibilities/rules';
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

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * Asks the operator how a pilot went: its runs on record, and how many of its cards they opened, since a job whose cards
 * nobody opens isn't earning its runs. The card is no job's own, so a full lane can't refuse it and the job can't retire it.
 */
export const postPilotReview = (agreement: Agreement, state: ResponsibilityState, now: Date): void => {
  const lane = `pilot:${agreement.name}:`;
  const failed = state.history.filter(({ outcome }) => outcome === OUTCOME.error).length;
  updateProposals((ledger) => {
    const cards = ledger.proposals.filter((card) => card.responsibility === agreement.name && !isRunCard(card) && card.state !== 'retired');
    const opened = cards.filter((card) => card.state === 'started').length;
    const record = [
      `${plural(state.history.length, 'run')} on record, ${failed} failed`,
      ...(cards.length ? [`${opened} of ${plural(cards.length, 'card')} opened`] : [])
    ].join('; ');
    const review: ProposalInput = {
      source: `${lane}${todayDate(now)}`,
      title: `Keep, change or drop: ${agreement.title}`,
      trigger: `Two weeks on trial: ${record}`,
      quote: '',
      detail: `Shows how its runs went, then asks whether to keep it, change it or drop it. It owns: ${agreement.owns}`,
      reach: 'Changes this job alone, and only after your answer.',
      estimate: '5m',
      due: '',
      folder: FOLDERS.HOME,
      prompt: `/${pluginName()}:responsibilities About the ${agreement.name} responsibility: its trial is over. Show me how its runs went, then ask me whether to keep it, change it or drop it.`
    };
    return { next: settleLane(ledger, '', ({ source }) => source.startsWith(lane), [review], now), result: undefined };
  });
};
