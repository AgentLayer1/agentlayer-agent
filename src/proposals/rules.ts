import { DAY_MS, isoMs, nextMorning, nowISO } from '@/shared/date';
import { freshId, shortId } from '@/shared/utils';
import type { Proposal, ProposalLedger } from './ledger';
import { isShown, type Decision, type MessageChoice } from '@/messages/choices';

const randomId = shortId('p');

/**
 * The most proposals one responsibility (or the operator's sessions) may have waiting, those put off included: the
 * deck has no limit of its own, and this keeps one feeder from filling it.
 */
export const BACKLOG = 10;

/**
 * The longest each text field may be; `proposal_add` refuses a proposal over any of them.
 */
export const LIMITS = { source: 120, title: 100, trigger: 160, quote: 200 } as const;

/**
 * What a source key looks like: `task:ab-012`, `gh:owner/repo#79`, `sync`.
 */
export const SOURCE_PATTERN = /^[a-z0-9][a-z0-9:._/#@-]*$/i;

// A source started within a day, or dismissed within a week, isn't proposed again.
const STARTED_QUIET_MS = DAY_MS;
const DISMISSED_QUIET_MS = 7 * DAY_MS;
// Decided proposals older than this are dropped, once no rule above can read them.
const KEEP_DECIDED_MS = 30 * DAY_MS;

export type ProposalInput = Pick<
  Proposal,
  'source' | 'title' | 'trigger' | 'quote' | 'detail' | 'reach' | 'estimate' | 'due' | 'prompt'
> &
  Partial<Pick<Proposal, 'folder' | 'workspace'>>;

const ownedBy = (responsibility: string) => (proposal: Proposal): boolean => proposal.responsibility === responsibility;

interface Refusal {
  source: string;
  title: string;
  reason: string;
}

/**
 * What a surface shows of a proposal: never its prompt.
 */
export type ProposalCard = Omit<Proposal, 'prompt' | 'state' | 'createdAt' | 'decidedAt' | 'source'> & { at: string };

const isWaiting = (proposal: Proposal): boolean => proposal.state === 'waiting';

// Why a source can't be proposed now, or '' when it can.
const blockedBy = (proposals: readonly Proposal[], source: string, nowMs: number): string => {
  const same = proposals.filter((proposal) => proposal.source === source);
  if (same.some(isWaiting)) {
    return 'already proposed';
  }
  if (same.some((proposal) => proposal.state === 'started' && nowMs - isoMs(proposal.decidedAt) < STARTED_QUIET_MS)) {
    return 'started in the last day';
  }
  if (same.some((proposal) => proposal.state === 'dismissed' && nowMs - isoMs(proposal.decidedAt) < DISMISSED_QUIET_MS)) {
    return 'dismissed in the last week';
  }
  return '';
};

const prune = (proposals: readonly Proposal[], nowMs: number): Proposal[] =>
  proposals.filter((proposal) => isWaiting(proposal) || nowMs - isoMs(proposal.decidedAt) < KEEP_DECIDED_MS);

interface Added {
  ledger: ProposalLedger;
  added: Proposal[];
  refused: Refusal[];
}

/**
 * Adds each input that isn't blocked by its source or by the backlog, in order.
 */
export const addProposals = (
  ledger: ProposalLedger,
  inputs: readonly ProposalInput[],
  now: Date,
  responsibility = '',
  makeId: () => string = randomId
): Added => {
  const nowMs = now.getTime();
  return inputs.reduce<Added>(
    (result, input) => {
      const { proposals } = result.ledger;
      const reason =
        blockedBy(proposals, input.source, nowMs) ||
        (proposals.filter(isWaiting).filter(ownedBy(responsibility)).length >= BACKLOG
          ? `${BACKLOG} of ${responsibility || 'yours'} are already waiting`
          : '');
      if (reason) {
        return { ...result, refused: [...result.refused, { source: input.source, title: input.title, reason }] };
      }
      const proposal: Proposal = {
        ...input,
        folder: input.folder ?? '',
        workspace: input.workspace ?? '',
        responsibility,
        id: freshId(new Set(proposals.map(({ id }) => id)), makeId),
        createdAt: nowISO(now),
        state: 'waiting',
        laterUntil: '',
        decidedAt: ''
      };
      return {
        ...result,
        ledger: { ...result.ledger, proposals: [...proposals, proposal] },
        added: [...result.added, proposal]
      };
    },
    { ledger: { ...ledger, proposals: prune(ledger.proposals, nowMs) }, added: [], refused: [] }
  );
};

interface Retiring {
  id: string;
  reason: string;
  /**
   * The source of the new proposal it makes way for, when it is retired only for that one.
   */
  for?: string | undefined;
}

interface Retired {
  ledger: ProposalLedger;
  retired: { id: string; title: string; reason: string }[];
  refused: { id: string; reason: string }[];
}

// Why a proposal can't be retired, or '' when it can: each responsibility retires only its own cards.
const keptBy = (proposal: Proposal | undefined, nowMs: number, responsibility: string): string => {
  if (!proposal) {
    return 'no such proposal';
  }
  if (proposal.responsibility !== responsibility) {
    return `it belongs to ${proposal.responsibility || 'a session of yours'}`;
  }
  if (!isWaiting(proposal)) {
    return `already ${proposal.state}`;
  }
  return isShown(proposal.laterUntil, nowMs) ? '' : 'put off by the operator';
};

/**
 * Withdraws showing proposals the agent no longer stands behind: outranked, already taken up by a session, or no longer
 * true. One put off with Later waits for the operator, and one already decided is theirs, so both are refused.
 */
export const retireProposals = (ledger: ProposalLedger, retiring: readonly Retiring[], now: Date, responsibility = ''): Retired => {
  const nowMs = now.getTime();
  return retiring.reduce<Retired>(
    (result, { id, reason }) => {
      const found = result.ledger.proposals.find((proposal) => proposal.id === id);
      const why = keptBy(found, nowMs, responsibility);
      if (!found || why) {
        return { ...result, refused: [...result.refused, { id, reason: why }] };
      }
      const retired: Proposal = { ...found, state: 'retired', decidedAt: nowISO(now) };
      return {
        ledger: {
          ...result.ledger,
          proposals: result.ledger.proposals.map((proposal) => (proposal.id === id ? retired : proposal))
        },
        retired: [...result.retired, { id, title: found.title, reason }],
        refused: result.refused
      };
    },
    { ledger, retired: [], refused: [] }
  );
};

interface Swapped extends Added {
  retired: Retired['retired'];
  kept: Retired['refused'];
}

/**
 * Retires, then adds, as one change to the ledger. A card retired to make way for one proposal goes only together with
 * that proposal, so a refused replacement frees no slot for anything else and a swap never only shrinks the list.
 */
export const swapProposals = (
  ledger: ProposalLedger,
  inputs: readonly ProposalInput[],
  retiring: readonly Retiring[],
  now: Date,
  responsibility = '',
  makeId: () => string = randomId
): Swapped => {
  const withdrawn = retireProposals(ledger, retiring.filter((item) => item.for === undefined), now, responsibility);
  const paired = retiring
    .filter((item) => item.for !== undefined)
    .reduce<Swapped>(
      (state, item) => {
        const replacement = inputs.find((input) => input.source === item.for);
        const out = retireProposals(state.ledger, [item], now, responsibility);
        if (out.retired.length === 0) {
          return { ...state, kept: [...state.kept, ...out.refused] };
        }
        const grown = addProposals(out.ledger, replacement ? [replacement] : [], now, responsibility, makeId);
        return !replacement || grown.added.length > 0
          ? { ...state, ledger: grown.ledger, added: [...state.added, ...grown.added], retired: [...state.retired, ...out.retired] }
          : { ...state, refused: [...state.refused, ...grown.refused], kept: [...state.kept, { id: item.id, reason: 'its replacement was refused' }] };
      },
      { ledger: withdrawn.ledger, added: [], refused: [], retired: withdrawn.retired, kept: withdrawn.refused }
    );
  const replacements = new Set(retiring.flatMap((item) => (item.for === undefined ? [] : [item.for])));
  const rest = addProposals(paired.ledger, inputs.filter((input) => !replacements.has(input.source)), now, responsibility, makeId);
  return { ...paired, ledger: rest.ledger, added: [...paired.added, ...rest.added], refused: [...paired.refused, ...rest.refused] };
};

// Later leaves a proposal waiting, with the time it shows again.
const STATE_OF: Record<MessageChoice, Proposal['state']> = { start: 'started', later: 'waiting', dismiss: 'dismissed' };

/**
 * Records the operator's choice. Start and Dismiss are final: a second Start changes nothing, so a double click can't
 * open two sessions. Later can be chosen again.
 */
export const decide = (
  ledger: ProposalLedger,
  id: string,
  choice: MessageChoice,
  now: Date
): Decision<ProposalLedger, Proposal> => {
  const found = ledger.proposals.find((proposal) => proposal.id === id);
  if (!found) {
    return { outcome: 'unknown' };
  }
  if (!isWaiting(found)) {
    return { outcome: 'already', item: found };
  }
  const proposal: Proposal = {
    ...found,
    state: STATE_OF[choice],
    laterUntil: choice === 'later' ? nextMorning(now) : '',
    decidedAt: nowISO(now)
  };
  return {
    outcome: 'decided',
    ledger: { ...ledger, proposals: ledger.proposals.map((item) => (item.id === id ? proposal : item)) },
    item: proposal
  };
};

/**
 * Puts a proposal back to waiting, for a Start whose session couldn't open.
 */
export const reopen = (ledger: ProposalLedger, id: string): ProposalLedger => ({
  ...ledger,
  proposals: ledger.proposals.map((proposal) =>
    proposal.id === id ? { ...proposal, state: 'waiting', laterUntil: '', decidedAt: '' } : proposal
  )
});

/**
 * Every proposal still to decide, oldest first, as a surface draws it; a surface filters out the ones put off with
 * `isShown` against its own clock.
 */
export const proposalCards = (ledger: ProposalLedger): ProposalCard[] =>
  ledger.proposals
    .filter(isWaiting)
    .map(({ id, title, trigger, quote, detail, reach, estimate, due, laterUntil, folder, workspace, responsibility, createdAt }) => ({
      id,
      responsibility,
      title,
      trigger,
      quote,
      detail,
      reach,
      estimate,
      due,
      laterUntil,
      folder,
      workspace,
      at: createdAt
    }));

export const showingNow = (ledger: ProposalLedger, now: Date): ProposalCard[] =>
  proposalCards(ledger).filter((card) => isShown(card.laterUntil, now.getTime()));

