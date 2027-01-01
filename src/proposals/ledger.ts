import { FILES } from '@/config';
import { isRecord } from '@/shared/json-block';
import { updateJson, type JsonUpdate } from '@/shared/update-json';
import { jsonProblem } from '@/shared/utils';
import { SESSION_ID } from '@/sessions/deliver';
import { readFileSync } from 'node:fs';
import { parseOptions, type AnswerOption } from './question';

// Answered: its question was. Retired: the agent withdrew it, taken up by a session already, or no longer true. Expired:
// it showed for a week unanswered.
const STATES = ['waiting', 'started', 'answered', 'dismissed', 'retired', 'expired'] as const;
type ProposalState = (typeof STATES)[number];

/**
 * A session the agent prepared and is waiting for a yes on.
 */
export interface Proposal {
  id: string;
  /**
   * What it came from, the key that keeps it from being proposed twice (`task:ab-012`, `gh:owner/repo#79`, `sync`).
   */
  source: string;
  /**
   * The responsibility whose run proposed it, its badge on every surface; '' when a person's session did.
   */
  responsibility: string;
  title: string;
  /**
   * What happened that made the agent propose it.
   */
  trigger: string;
  /**
   * The source's own words, '' when none help.
   */
  quote: string;
  detail: string;
  /**
   * What the session may touch.
   */
  reach: string;
  /**
   * How long it should take (`5m`).
   */
  estimate: string;
  /**
   * When it presses (`due Sat`), '' when nothing does.
   */
  due: string;
  prompt: string;
  /**
   * The folder the work lives in (a repo or the home), '' when none was named; it places the session Start opens.
   */
  folder: string;
  /**
   * The pull request whose merge or close leaves it nothing to do (`owner/repo#79`); absent when none does.
   */
  pr?: string;
  /**
   * Set when Start opens no session but closes the task its source names.
   */
  closesTask?: true;
  /**
   * A draft the work already has, by its path in the home (`reports/drafts/…`); absent when Start begins from nothing.
   */
  draft?: string;
  /**
   * The answers it offers, when its title is a question; absent on a card that only offers a session.
   */
  options?: AnswerOption[];
  /**
   * The option its maker would choose, from 1.
   */
  pick?: number;
  /**
   * What the operator last answered, an option's label or their own words; absent until they do.
   */
  answer?: string;
  /**
   * The option they chose, from 1; absent when they used their own words.
   */
  picked?: number;
  /**
   * The Claude Code session its question was left in, which a reply and the operator's own words go to.
   */
  session?: string;
  createdAt: string;
  state: ProposalState;
  /**
   * When a waiting proposal put off with Later shows again, an ISO time with an offset; '' when it shows now.
   */
  laterUntil: string;
  decidedAt: string;
  /**
   * The pull request whose end retired it (`owner/repo#79 merged 2026-12-16T19:12`); absent for any other reason.
   */
  retiredBy?: string;
}

export interface ProposalLedger {
  proposals: Proposal[];
}

export const EMPTY_LEDGER: ProposalLedger = { proposals: [] };

const TEXT_FIELDS = [
  'id',
  'source',
  'title',
  'trigger',
  'quote',
  'detail',
  'reach',
  'estimate',
  'due',
  'prompt',
  'createdAt',
  'laterUntil',
  'decidedAt'
] as const;

// Fields added after the first ledgers were written read as '' when absent, so an older entry is never dropped.
const optional = (value: unknown): string => (typeof value === 'string' ? value : '');

const isState = (value: unknown): value is ProposalState => STATES.some((state) => state === value);

// A ledger written before Skip became Dismiss says `skipped`; it reads as the state it always meant.
const stateOf = (value: unknown): unknown => (value === 'skipped' ? 'dismissed' : value);

// A hand-edited entry missing a field is dropped, never half-read: a proposal without its prompt can't be started.
const parseProposal = (data: unknown): Proposal | null => {
  const state = isRecord(data) ? stateOf(data.state) : undefined;
  if (!isRecord(data) || !isState(state) || !TEXT_FIELDS.every((field) => typeof data[field] === 'string')) {
    return null;
  }
  const text = (field: (typeof TEXT_FIELDS)[number]): string => String(data[field]);
  const options = parseOptions(data.options);
  return {
    id: text('id'),
    source: text('source'),
    title: text('title'),
    trigger: text('trigger'),
    quote: text('quote'),
    detail: text('detail'),
    reach: text('reach'),
    estimate: text('estimate'),
    due: text('due'),
    prompt: text('prompt'),
    createdAt: text('createdAt'),
    laterUntil: text('laterUntil'),
    decidedAt: text('decidedAt'),
    folder: optional(data.folder),
    responsibility: optional(data.responsibility),
    state,
    ...(typeof data.pr === 'string' ? { pr: data.pr } : {}),
    ...(data.closesTask === true ? { closesTask: true } : {}),
    ...(typeof data.draft === 'string' ? { draft: data.draft } : {}),
    ...(options.length ? { options } : {}),
    ...(options.length && typeof data.pick === 'number' ? { pick: data.pick } : {}),
    ...(typeof data.answer === 'string' ? { answer: data.answer } : {}),
    ...(typeof data.picked === 'number' ? { picked: data.picked } : {}),
    ...(typeof data.session === 'string' && SESSION_ID.test(data.session) ? { session: data.session } : {}),
    ...(typeof data.retiredBy === 'string' ? { retiredBy: data.retiredBy } : {})
  };
};

export const parseLedger = (data: unknown): ProposalLedger => {
  if (!isRecord(data)) {
    return EMPTY_LEDGER;
  }
  const proposals = Array.isArray(data.proposals) ? data.proposals.map(parseProposal) : [];
  return { proposals: proposals.filter((proposal): proposal is Proposal => proposal !== null) };
};

export const readProposalLedger = (): ProposalLedger => {
  try {
    return parseLedger(JSON.parse(readFileSync(FILES.PROPOSALS, 'utf-8')));
  } catch {
    return EMPTY_LEDGER;
  }
};

/**
 * What's wrong with the ledger file, or '' when it is missing or reads. A display can still draw the empty ledger
 * `readProposalLedger` gives for it; anything that writes stops.
 */
export const ledgerProblem = (): string => jsonProblem(FILES.PROPOSALS);

/**
 * Changes the deck under its lock: `change` gets the deck as it is now, and every decision against it is made there.
 */
export const updateProposals = <R>(change: (ledger: ProposalLedger) => JsonUpdate<ProposalLedger, R>): R =>
  updateJson(FILES.PROPOSALS, parseLedger, change);
