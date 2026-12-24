import { FOLDERS } from '@/config';
import { updateProposals, type ProposalLedger } from '@/proposals/ledger';
import { isRunCard, settleLane, type ProposalInput } from '@/proposals/rules';
import { OUTCOME, type ResponsibilityState } from '@/responsibilities/rules';
import { RESPONSIBILITY_STATUS, type Agreement } from '@/responsibilities/schema';
import { DAY_MS, isoMs, todayDate } from '@/shared/date';
import { pluginName } from '@/shared/naming';
import { countOf } from '@/shared/utils';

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

const TRIAL_MS = 14 * DAY_MS;

/**
 * The deck with a card asking how a pilot went, once its trial is two weeks old: this trial's runs on record, and how many
 * of its cards were opened, since a job whose cards nobody opens isn't earning its runs. It is asked while the deck remembers no
 * card about this trial, so one ignored is asked again about a month on. The card is no job's own, so a full lane can't
 * refuse it and the job can't retire it. A pilot with a review date or an end is left to it, and
 * one that never ran, such as one waiting on a job that is off, has nothing to ask about.
 */
export const askAboutTrial = (ledger: ProposalLedger, agreement: Agreement, state: ResponsibilityState, now: Date): ProposalLedger => {
  const { name, title, owns, status, review, until } = agreement;
  const isOver = state.pilotSince !== undefined && now.getTime() - isoMs(state.pilotSince) >= TRIAL_MS;
  const source = `trial:${name}:${(state.pilotSince ?? '').slice(0, 10)}`;
  const inTrial = (at: string): boolean => isoMs(at) >= isoMs(state.pilotSince ?? '');
  const runs = state.history.filter(({ at }) => inTrial(at));
  const isAsked = ledger.proposals.some((card) => card.source === source);
  if (status !== RESPONSIBILITY_STATUS.pilot || review || until || !isOver || !runs.length || isAsked) {
    return ledger;
  }
  const failed = runs.filter(({ outcome }) => outcome === OUTCOME.error).length;
  const cards = ledger.proposals.filter(
    (card) => card.responsibility === name && !isRunCard(card) && card.state !== 'retired' && inTrial(card.createdAt)
  );
  const opened = cards.filter((card) => card.state === 'started').length;
  const record = [
    `${countOf(runs.length, 'run')} on record, ${failed} failed`,
    ...(cards.length ? [`${opened} of ${countOf(cards.length, 'card')} opened`] : [])
  ].join('; ');
  const card: ProposalInput = {
    source,
    title: `Keep, change or drop: ${title}`,
    trigger: `Two weeks on trial: ${record}`,
    quote: '',
    detail: `Shows how its runs went, then asks whether to keep it, change it or drop it. It owns: ${owns}`,
    reach: 'Changes this job alone, and only after your answer.',
    estimate: '5m',
    due: '',
    folder: FOLDERS.HOME,
    prompt: `/${pluginName()}:responsibilities About the ${name} responsibility: its trial is over. Show me how its runs went, then ask me whether to keep it, change it or drop it.`
  };
  return settleLane(ledger, '', (proposal) => proposal.source === source, [card], now);
};
