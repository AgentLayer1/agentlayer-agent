import { DAY_MS, isoMs, localISO, nowISO, shiftDate, todayDate } from '@/shared/date';
import { freshId, shortId } from '@/shared/utils';
import type { Proposal, ProposalLedger } from './ledger';
import { isShown, type Decision, type MessageChoice } from '@/messages/choices';
import { subjectsIn, taskIdOf, type SubjectOf } from '@/messages/subject';
import { decideAmong, reopenAmong } from '@/messages/decide';
import { ANSWER_MAX, DOES, doesText, plainWords, type AnswerOption, type GivenAnswer, type Question, type Reply } from './question';

const randomId = shortId('p');

/**
 * The most proposals one responsibility (or the operator's sessions) may have waiting, those put off included: the
 * deck has no limit of its own, and this keeps one feeder from filling it.
 */
export const BACKLOG = 10;

/**
 * The longest each text field may be; `proposal_add` refuses a proposal over any of them.
 */
export const LIMITS = { source: 120, title: 100, trigger: 160, quote: 200, prompt: 8000 } as const;

/**
 * What a source key looks like: `task:ab-012`, `gh:owner/repo#79`, `sync`.
 */
export const SOURCE_PATTERN = /^[a-z0-9][a-z0-9:._/#@-]*$/i;

// A source started or answered within a day isn't proposed again.
const STARTED_QUIET_MS = DAY_MS;
// Nor is one dismissed within a week. A dismissal at a moment on a pull request (`review:…#79@<commit>:…`) is for good and
// for every card of that lane at that commit, or on that pull request when no commit is named, until there's news. A year
// stands in for good, so the ledger can't grow without end.
const MOMENT = /^.+#\d+@(?:[0-9a-f]{7}\b)?/;
const dismissalKey = (source: string): string => MOMENT.exec(source)?.[0] ?? source;
const dismissedQuietMs = ({ source }: Proposal): number => (MOMENT.test(source) ? 365 : 7) * DAY_MS;
// Decided proposals older than this are dropped, once no rule above can read them.
const KEEP_DECIDED_MS = 30 * DAY_MS;
// No rule here reads a retired card. It stays so a tap on one a surface still shows says it retired, and so the tasks job
// won't propose again what an ended pull request retired; a week lets the task's file catch up.
const KEEP_RETIRED_MS = 7 * DAY_MS;
// A card nobody answered leaves the deck after a week on show, as a note does, and its source rests two.
const SHOWN_MS = 7 * DAY_MS;
const EXPIRED_QUIET_MS = 14 * DAY_MS;

export type ProposalInput = Pick<
  Proposal,
  'source' | 'title' | 'trigger' | 'quote' | 'detail' | 'reach' | 'estimate' | 'due' | 'prompt'
> &
  Partial<Pick<Proposal, 'folder' | 'pr' | 'closesTask' | 'draft' | 'question'>> & {
    /** When something last happened on it, an ISO time: later than its dismissal, it brings the card back. Never stored. */
    newsAt?: string;
    /** The task behind it, when its source names one: what may bring an expired card back. Never stored. */
    task?: CardTask;
  };

/** What the deck's rules ask about the task behind a card. */
export interface CardTask {
  readonly id: string;
  readonly isClosed: boolean;
  /** Overdue, or due within a week. */
  readonly isPressing: boolean;
  /** The day it last changed, as its file has it; '' when it doesn't say. */
  readonly updated: string;
}

/** The task behind a card's source, undefined when it names none. */
export type TaskOf = (source: string) => CardTask | undefined;

const ownedBy = (responsibility: string) => (proposal: Proposal): boolean => proposal.responsibility === responsibility;

interface Refusal {
  source: string;
  title: string;
  reason: string;
}

/** An answer a card offers, as a surface shows it: its maker's label, and what it does in the code's words. */
export interface ShownOption {
  label: string;
  does: string;
}

/**
 * What a surface shows of a proposal: never its prompt.
 */
export type ProposalCard = Omit<Proposal, 'prompt' | 'state' | 'createdAt' | 'decidedAt' | 'source' | 'question' | 'answer'> & {
  at: string;
  about?: string;
  options?: ShownOption[];
  pick?: number;
};

const isWaiting = (proposal: Proposal): boolean => proposal.state === 'waiting';

const settledAs = (proposal: Proposal, state: Proposal['state'], now: Date): Proposal => ({ ...proposal, state, decidedAt: nowISO(now) });

/** A run's card is keyed by its run: a job keeps one, a newer run's replacing it, and it never counts toward the backlog. */
export const RUN_SOURCE = 'run:';
export const isRunCard = (proposal: { readonly source: string }): boolean => proposal.source.startsWith(RUN_SOURCE);

const keptFor = (proposal: Proposal): number => {
  if (proposal.state === 'retired') {
    return KEEP_RETIRED_MS;
  }
  return proposal.state === 'dismissed' ? Math.max(KEEP_DECIDED_MS, dismissedQuietMs(proposal)) : KEEP_DECIDED_MS;
};

// Why a source can't be proposed now, or '' when it can.
const blockedBy = (proposals: readonly Proposal[], { source, newsAt = '', task }: ProposalInput, nowMs: number): string => {
  const same = proposals.filter((proposal) => proposal.source === source);
  if (same.some(isWaiting)) {
    return 'already proposed';
  }
  // What a session asked stays asked there, so its card rests as a dismissed one does once answered.
  const taken = same.find(
    ({ state, decidedAt, question }) => (state === 'started' || state === 'answered') && nowMs - isoMs(decidedAt) < (question?.asker ? 7 * DAY_MS : STARTED_QUIET_MS)
  );
  if (taken) {
    return `${taken.state} in the last ${taken.question?.asker ? 'week' : 'day'}`;
  }
  const isExpired = same.some(
    (proposal) =>
      proposal.state === 'expired' &&
      !task?.isPressing &&
      proposal.decidedAt.slice(0, 10) > (task?.updated ?? '') &&
      nowMs - isoMs(proposal.decidedAt) < EXPIRED_QUIET_MS
  );
  if (isExpired) {
    return 'left unanswered for a week, and unchanged since';
  }
  const isDismissed = proposals.some(
    (proposal) =>
      proposal.state === 'dismissed' &&
      dismissalKey(proposal.source) === dismissalKey(source) &&
      isoMs(proposal.decidedAt) >= isoMs(newsAt) &&
      nowMs - isoMs(proposal.decidedAt) < dismissedQuietMs(proposal)
  );
  return isDismissed ? 'dismissed by the operator' : '';
};

const prune = (proposals: readonly Proposal[], nowMs: number): Proposal[] =>
  proposals.filter((proposal) => isWaiting(proposal) || nowMs - isoMs(proposal.decidedAt) < keptFor(proposal));

interface Added {
  ledger: ProposalLedger;
  added: Proposal[];
  refused: Refusal[];
}

const proposalOf = (
  { newsAt: _newsAt, task: _task, ...input }: ProposalInput,
  responsibility: string,
  proposals: readonly Proposal[],
  now: Date,
  makeId: () => string
): Proposal => ({
  ...input,
  folder: input.folder ?? '',
  responsibility,
  id: freshId(new Set(proposals.map(({ id }) => id)), makeId),
  createdAt: nowISO(now),
  state: 'waiting',
  laterUntil: '',
  decidedAt: ''
});

// The card a new one with a draft takes the place of: the one waiting on the same task without a draft, whoever posted
// it, since it is the same work, further along.
const draftlessTwin = (proposals: readonly Proposal[], { source, draft, task }: ProposalInput): Proposal | undefined =>
  draft && task ? proposals.find((proposal) => proposal.source === source && isWaiting(proposal) && !proposal.draft) : undefined;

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
      const twin = draftlessTwin(result.ledger.proposals, input);
      const proposals = result.ledger.proposals.map((proposal) =>
        proposal === twin ? settledAs(proposal, 'retired', now) : proposal
      );
      const reason =
        blockedBy(proposals, input, nowMs) ||
        (proposals.filter((proposal) => isWaiting(proposal) && !isRunCard(proposal)).filter(ownedBy(responsibility)).length >=
        BACKLOG
          ? `${BACKLOG} of ${responsibility || 'yours'} are already waiting`
          : '');
      if (reason) {
        return { ...result, refused: [...result.refused, { source: input.source, title: input.title, reason }] };
      }
      // One the operator put off keeps its time, so the draft is there when the card comes back.
      const proposal = { ...proposalOf(input, responsibility, proposals, now, makeId), laterUntil: twin?.laterUntil ?? '' };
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
  /** The newer card on the same task that does its work, which lets a job retire a card it didn't post. */
  coveredBy?: string;
}

interface Retired {
  ledger: ProposalLedger;
  retired: { id: string; title: string; reason: string }[];
  refused: { id: string; reason: string }[];
}

// Whether the card `coveredBy` can stand in for `proposal`: newer, still waiting, and on the same task.
const isCovered = (proposals: readonly Proposal[], proposal: Proposal, coveredBy: string, taskOf: TaskOf): boolean => {
  const task = taskOf(proposal.source);
  return proposals.some(
    (cover) =>
      cover.id === coveredBy && isWaiting(cover) && isoMs(cover.createdAt) > isoMs(proposal.createdAt) && task !== undefined && taskOf(cover.source)?.id === task.id
  );
};

// Why a proposal can't be retired, or '' when it can: each responsibility retires its own cards, and another's only for a
// newer card that covers it.
const keptBy = (
  proposals: readonly Proposal[],
  { id, coveredBy }: Retiring,
  nowMs: number,
  responsibility: string,
  taskOf: TaskOf
): string => {
  const proposal = proposals.find((each) => each.id === id);
  if (!proposal) {
    return 'no such proposal';
  }
  if (coveredBy && !isCovered(proposals, proposal, coveredBy, taskOf)) {
    return `${coveredBy} is no newer card waiting on the same task`;
  }
  if (!coveredBy && proposal.responsibility !== responsibility) {
    return `it belongs to ${proposal.responsibility || 'a session of yours'}`;
  }
  if (!isWaiting(proposal)) {
    return `already ${proposal.state}`;
  }
  return isShown(proposal.laterUntil, nowMs) ? '' : 'put off by the operator';
};

/**
 * Withdraws showing proposals the agent no longer stands behind: already taken up by a session, or no longer
 * true. One put off with Later waits for the operator, and one already decided is theirs, so both are refused.
 */
export const retireProposals = (
  ledger: ProposalLedger,
  retiring: readonly Retiring[],
  now: Date,
  responsibility = '',
  taskOf: TaskOf = () => undefined
): Retired => {
  const nowMs = now.getTime();
  return retiring.reduce<Retired>(
    (result, each) => {
      const { id, reason } = each;
      const found = result.ledger.proposals.find((proposal) => proposal.id === id);
      const why = keptBy(result.ledger.proposals, each, nowMs, responsibility, taskOf);
      if (!found || why) {
        return { ...result, refused: [...result.refused, { id, reason: why }] };
      }
      const retired: Proposal = settledAs(found, 'retired', now);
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
 * Retires, then adds, as one change to the ledger.
 */
export const swapProposals = (
  ledger: ProposalLedger,
  inputs: readonly ProposalInput[],
  retiring: readonly Retiring[],
  now: Date,
  responsibility = '',
  taskOf?: TaskOf
): Swapped => {
  const withdrawn = retireProposals(ledger, retiring, now, responsibility, taskOf);
  const grown = addProposals(withdrawn.ledger, inputs, now, responsibility);
  return { ...grown, retired: withdrawn.retired, kept: withdrawn.refused };
};

// The pull request a card is about, '' for any other card.
const prOf = subjectsIn([]);

/**
 * The waiting card of `owner`'s that `card` only brings up to a new push: on the same pull request, with no news since.
 */
export const pushedCard = ({ proposals }: ProposalLedger, owner: string, card: ProposalInput): Proposal | undefined =>
  proposals.filter(ownedBy(owner)).find(
    (last) =>
      isWaiting(last) && prOf(last) !== '' && prOf(last) === prOf(card) && isoMs(last.createdAt) >= isoMs(card.newsAt ?? '')
  );

/**
 * Settles the cards an owner's code keeps in one lane, as one change: its waiting cards there that `cards` no longer
 * holds retire, put off or not, since the code says what's true now, and the new ones join outside the owner's backlog,
 * each source once (one already waiting, or started or dismissed too lately, is left as it is). One put off until later
 * stays so through a push.
 */
export const settleLane = (
  ledger: ProposalLedger,
  owner: string,
  inLane: (proposal: Proposal) => boolean,
  cards: readonly ProposalInput[],
  now: Date,
  makeId: () => string = randomId
): ProposalLedger => {
  const nowMs = now.getTime();
  const holding = new Set(cards.map(({ source }) => source));
  const settled = prune(ledger.proposals, nowMs).map((proposal): Proposal =>
    proposal.responsibility === owner && isWaiting(proposal) && inLane(proposal) && !holding.has(proposal.source)
      ? settledAs(proposal, 'retired', now)
      : proposal
  );
  const proposals = cards.reduce<Proposal[]>(
    (current, card) =>
      blockedBy(current, card, nowMs)
        ? current
        : [
            ...current,
            { ...proposalOf(card, owner, current, now, makeId), laterUntil: pushedCard(ledger, owner, card)?.laterUntil ?? '' }
          ],
    settled
  );
  return { ...ledger, proposals };
};

/**
 * The deck without what no longer belongs on it: a card whose task closed retires, and one shown for a week with no
 * answer expires. Kept are a run's own card, the cards of a job whose code keeps them true (`keepsOwn`), one put off
 * until later, and anything with a date on it: a card that names when it presses, or whose task does.
 */
export const sweepDeck = (
  ledger: ProposalLedger,
  taskOf: TaskOf,
  keepsOwn: (responsibility: string) => boolean,
  now: Date
): ProposalLedger => {
  const nowMs = now.getTime();
  const settled = (proposal: Proposal): Proposal['state'] => {
    if (!isWaiting(proposal) || isRunCard(proposal) || keepsOwn(proposal.responsibility)) {
      return proposal.state;
    }
    const task = taskOf(proposal.source);
    if (task?.isClosed) {
      return 'retired';
    }
    const shownFor = nowMs - Math.max(isoMs(proposal.createdAt), isoMs(proposal.laterUntil));
    const isDated = proposal.due !== '' || task?.isPressing === true;
    return shownFor >= SHOWN_MS && !isDated ? 'expired' : proposal.state;
  };
  return {
    ...ledger,
    proposals: prune(ledger.proposals, nowMs).map((proposal) => {
      const state = settled(proposal);
      return state === proposal.state ? proposal : settledAs(proposal, state, now);
    })
  };
};

/** The cards that expired in the day before `now`, by title. */
export const expiredLately = (ledger: ProposalLedger, now: Date): string[] =>
  ledger.proposals
    .filter(({ state, decidedAt }) => state === 'expired' && now.getTime() - isoMs(decidedAt) < DAY_MS)
    .map(({ title }) => title);

/** What the agent's jobs wrote on their own in the day before `now`, by title: each waits as a card with its draft. */
export const draftedLately = (ledger: ProposalLedger, now: Date): string[] =>
  ledger.proposals
    .filter(({ draft, responsibility, createdAt }) => draft && responsibility && now.getTime() - isoMs(createdAt) < DAY_MS)
    .map(({ title }) => title);

/**
 * Records the operator's choice, as `decideAmong` does for every kind of message.
 */
export const decide = (
  ledger: ProposalLedger,
  id: string,
  choice: MessageChoice,
  now: Date
): Decision<ProposalLedger, Proposal> => {
  const decision = decideAmong(ledger.proposals, id, choice, now);
  return decision.outcome === 'decided' ? { ...decision, ledger: { ...ledger, proposals: decision.ledger } } : decision;
};

/**
 * Puts a proposal back to waiting, for a Start whose session couldn't open.
 */
export const reopen = (ledger: ProposalLedger, id: string): ProposalLedger => ({
  ...ledger,
  proposals: reopenAmong(ledger.proposals, id)
});

type Answered =
  | { outcome: 'answered'; ledger: ProposalLedger; item: Proposal & { answer: GivenAnswer }; before: Proposal; option?: AnswerOption }
  | { outcome: 'unknown' }
  | { outcome: 'already'; item: Proposal }
  | { outcome: 'refused'; reason: string };

// The morning an answer that asks again puts its card off to.
const againOn = ({ inDays = 1 }: AnswerOption, at: Date): string => localISO(shiftDate(todayDate(at), inDays), '08:00');

// Whether this same answer already puts the card off, so the press was made twice. Another answer may still replace it.
const isRepeat = ({ answer, laterUntil }: Proposal, pick: number, option: AnswerOption, now: Date): boolean =>
  option.does === DOES.again && answer?.pick === pick && !isShown(laterUntil, now.getTime());

/**
 * Records the operator's answer to a waiting card's question. One that asks again stays waiting, put off until 08:00 on
 * its day, and one that opens a session stays waiting for its Start; any other settles the card.
 */
export const answerAmong = (ledger: ProposalLedger, id: string, reply: Reply, now: Date): Answered => {
  const before = ledger.proposals.find((proposal) => proposal.id === id);
  if (!before) {
    return { outcome: 'unknown' };
  }
  if (isWaiting(before) && !before.question) {
    return { outcome: 'refused', reason: `${before.title}: this card asks nothing.` };
  }
  const option = 'pick' in reply ? before.question?.options[reply.pick - 1] : undefined;
  if (!isWaiting(before) || (option && 'pick' in reply && isRepeat(before, reply.pick, option, now))) {
    return { outcome: 'already', item: before };
  }
  const words = 'text' in reply ? plainWords(reply.text).slice(0, ANSWER_MAX) : option?.label;
  if (!words) {
    return { outcome: 'refused', reason: 'pick' in reply ? `${before.title} has no answer ${reply.pick}.` : 'Write an answer first.' };
  }
  const answered: Proposal & { answer: GivenAnswer } = { ...before, answer: { words, at: nowISO(now), ...('pick' in reply ? { pick: reply.pick } : {}) } };
  const item: Proposal & { answer: GivenAnswer } =
    option?.does === DOES.again
      ? { ...answered, laterUntil: againOn(option, now) }
      : option?.does === DOES.session
        ? answered
        : { ...answered, state: 'answered', laterUntil: '', decidedAt: nowISO(now) };
  return { outcome: 'answered', ledger: withCard(ledger, item), item, before, ...(option ? { option } : {}) };
};

/** The ledger with `card` in the place of the one that has its id. */
export const withCard = (ledger: ProposalLedger, card: Proposal): ProposalLedger => ({
  ...ledger,
  proposals: ledger.proposals.map((proposal) => (proposal.id === card.id ? card : proposal))
});

// How long an answer is news to the jobs that post cards.
const ANSWER_NEWS_MS = 3 * DAY_MS;

interface AnsweredCard extends Proposal {
  question: Question;
  answer: GivenAnswer;
}

/**
 * The cards whose question the operator answered, whatever became of them since, newest answer first. An answer to a
 * session went there, and is no job's to act on.
 */
export const answeredCards = ({ proposals }: ProposalLedger): AnsweredCard[] =>
  proposals
    .flatMap((proposal) => {
      const { question, answer } = proposal;
      return question && answer && !question.asker ? [{ ...proposal, question, answer }] : [];
    })
    .toSorted((first, second) => isoMs(second.answer.at) - isoMs(first.answer.at));

/** Those answered lately: what the jobs that post cards read before they ask anything else. */
export const answeredLately = (ledger: ProposalLedger, now: Date): AnsweredCard[] =>
  answeredCards(ledger).filter(({ answer }) => now.getTime() - isoMs(answer.at) < ANSWER_NEWS_MS);

/** A card's question and what came back, each in quotes, so nothing a job wrote in one can pass for the other, or for a line. */
export const exchange = (title: string, { words, pick }: GivenAnswer): string =>
  `${JSON.stringify(title)} → ${pick ? 'chose' : 'wrote'} ${JSON.stringify(words)}`;

/** Those answers as a job's brief lists them: when, whose question it was, what was said, and what it was about. */
export const answerLines = (ledger: ProposalLedger, now: Date): string[] =>
  answeredLately(ledger, now).map(
    ({ answer, responsibility, title, source }) => `- ${answer.at.slice(0, 16)} · ${responsibility || 'a session'} asked ${exchange(title, answer)} (${source})`
  );

/**
 * Every proposal still to decide, oldest first, as a surface draws it; a surface filters out the ones put off with
 * `isShown` against its own clock. `aboutOf` names what each is about, for a surface that shows one item per subject; a
 * card that closes its task has a button of its own, so it stays apart.
 */
export const proposalCards = (ledger: ProposalLedger, aboutOf: SubjectOf = () => ''): ProposalCard[] =>
  ledger.proposals.filter(isWaiting).map((proposal) => {
    const { id, title, trigger, quote, detail, reach, estimate, due, laterUntil, folder, responsibility, createdAt, closesTask, draft, question } = proposal;
    const about = closesTask ? '' : aboutOf(proposal);
    return {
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
      ...(closesTask ? { closesTask } : {}),
      ...(draft ? { draft } : {}),
      ...(question
        ? {
            options: question.options.map((option) => ({ label: option.label, does: doesText(option, taskIdOf(proposal.source) !== '') })),
            ...(question.pick ? { pick: question.pick } : {})
          }
        : {}),
      ...(about ? { about } : {}),
      at: createdAt
    };
  });

export const showingNow = (ledger: ProposalLedger, now: Date, aboutOf?: SubjectOf): ProposalCard[] =>
  proposalCards(ledger, aboutOf).filter((card) => isShown(card.laterUntil, now.getTime()));

