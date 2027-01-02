import { KINDS } from '@/responsibilities/kinds';
import { RUN_STATE, TERM, termOf, type ResponsibilityState, type RunRecord } from '@/responsibilities/rules';
import { DOT, GROUP, LANE_ORDER, type Group } from '../../mods/shared/lanes';
import { RESPONSIBILITY_STATUS, type Agreement, type Fields, type Loaded } from '@/responsibilities/schema';

const HISTORY_SHOWN = 5;

/** One responsibility as every surface draws it: the row is the first six fields, the arm card is the whole. */
export interface ResponsibilityCard {
  readonly name: string;
  readonly title: string;
  readonly category?: Agreement['category'];
  readonly group: Group;
  readonly dot: string;
  readonly line: string;
  readonly nextDueAt?: string;
  /** Its work needs a model and the heartbeat runs only checks, so it never comes due here. */
  readonly needsAi?: true;
  readonly lastRunAt?: string;
  readonly reviewDue: boolean;
  readonly status?: Agreement['status'];
  readonly owns?: string;
  readonly doneWhen?: string;
  readonly schedule?: string;
  readonly scheduleText?: string;
  readonly engage?: Agreement['engage'];
  readonly context?: Agreement['context'];
  readonly model?: string;
  readonly tools: readonly string[];
  readonly commands: readonly string[];
  readonly covers: Agreement['covers'];
  readonly replaces?: string;
  readonly settings: Fields;
  readonly staleAfterMinutes?: number;
  readonly runsPerDay?: number;
  readonly runsToday: number;
  /** The heartbeat's own job it is, which its wake runs. */
  readonly handler?: string;
  readonly maxItemsPerRun?: number;
  readonly review?: string;
  readonly shipsOn?: boolean;
  readonly until?: string;
  readonly waitingOn?: string;
  readonly waitingSince?: string;
  readonly runningSince?: string;
  readonly needs?: string;
  readonly history: readonly RunRecord[];
  readonly files: readonly string[];
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

// A card job's claim on its post is the tick's own bookkeeping, never a run the operator would see going.
const runningOf = (state: ResponsibilityState): string | undefined =>
  state.run && !KINDS[state.run.kind].postsCard ? state.run.startedAt : undefined;

const groupOf = (agreement: Agreement, state: ResponsibilityState, day: string): Group => {
  if (agreement.status === RESPONSIBILITY_STATUS.retired || termOf(agreement, day) === TERM.ended) {
    return GROUP.retired;
  }
  if (agreement.status === RESPONSIBILITY_STATUS.paused) {
    return GROUP.paused;
  }
  if (agreement.status === RESPONSIBILITY_STATUS.proposed) {
    return GROUP.proposed;
  }
  if (runningOf(state)) {
    return GROUP.running;
  }
  if (state.state === RUN_STATE.needsYou) {
    return GROUP.needsYou;
  }
  if (state.state === RUN_STATE.error) {
    return GROUP.error;
  }
  if (state.state === RUN_STATE.waiting) {
    return GROUP.waiting;
  }
  return agreement.status === RESPONSIBILITY_STATUS.pilot ? GROUP.pilot : GROUP.active;
};

const lineOf = (group: Group, agreement: Agreement, state: ResponsibilityState): string => {
  if (group === GROUP.needsYou) {
    return state.needs || state.lastLine || 'needs you';
  }
  if (group === GROUP.waiting) {
    return `waiting on ${state.waitingOn ?? 'something outside'}`;
  }
  if (group === GROUP.running) {
    return 'running';
  }
  if (group === GROUP.proposed) {
    return agreement.title;
  }
  return state.lastLine || (state.history.length === 0 ? 'not run yet' : 'quiet');
};

/** The card for one loaded responsibility and its state; `nextDueAt` is worked out by the caller, so this stays pure. */
export const cardOf = (loaded: Loaded, state: ResponsibilityState, day: string, nextDueAt?: string): ResponsibilityCard => {
  if (loaded.kind === 'invalid') {
    return {
      name: loaded.name,
      title: loaded.name,
      group: GROUP.invalid,
      dot: DOT.invalid,
      line: loaded.errors[0] ?? 'invalid',
      reviewDue: false,
      tools: [],
      commands: [],
      covers: [],
      settings: {},
      runsToday: state.runsToday,
      history: state.history.slice(0, HISTORY_SHOWN),
      files: loaded.layers.map((layer) => layer.path),
      warnings: loaded.warnings,
      errors: loaded.errors
    };
  }
  const { agreement } = loaded;
  const group = groupOf(agreement, state, day);
  const term = termOf(agreement, day);
  return {
    name: agreement.name,
    title: agreement.title,
    ...(agreement.category ? { category: agreement.category } : {}),
    group,
    dot: DOT[group],
    line: lineOf(group, agreement, state),
    ...(nextDueAt && (group === GROUP.active || group === GROUP.pilot || group === GROUP.waiting) ? { nextDueAt } : {}),
    ...(state.lastRunAt ? { lastRunAt: state.lastRunAt } : {}),
    reviewDue: term === TERM.reviewDue || term === TERM.pauseForReview,
    status: agreement.status,
    owns: agreement.owns,
    doneWhen: agreement.doneWhen,
    schedule: agreement.schedule,
    scheduleText: agreement.scheduleText,
    engage: agreement.engage,
    context: agreement.context,
    ...(agreement.model ? { model: agreement.model } : {}),
    tools: agreement.tools,
    commands: agreement.commands,
    covers: agreement.covers,
    ...(agreement.replaces ? { replaces: agreement.replaces } : {}),
    settings: agreement.settings,
    staleAfterMinutes: agreement.staleAfterMinutes,
    runsPerDay: agreement.runsPerDay,
    runsToday: state.day === day ? state.runsToday : 0,
    ...(agreement.handler ? { handler: agreement.handler } : {}),
    ...(agreement.maxItemsPerRun ? { maxItemsPerRun: agreement.maxItemsPerRun } : {}),
    ...(agreement.review ? { review: agreement.review } : {}),
    ...(agreement.shipsOn ? { shipsOn: true } : {}),
    ...(agreement.until ? { until: agreement.until } : {}),
    ...(state.waitingOn ? { waitingOn: state.waitingOn } : {}),
    ...(state.waitingSince ? { waitingSince: state.waitingSince } : {}),
    ...(runningOf(state) ? { runningSince: runningOf(state) } : {}),
    ...(state.needs ? { needs: state.needs } : {}),
    history: state.history.slice(0, HISTORY_SHOWN),
    files: agreement.layers.map((layer) => layer.path),
    warnings: loaded.warnings,
    errors: []
  };
};

/** Cards in the order every surface shows them: by lane, then by name. */
export const sortCards = (cards: readonly ResponsibilityCard[]): ResponsibilityCard[] =>
  [...cards].sort((first, second) => LANE_ORDER.indexOf(first.group) - LANE_ORDER.indexOf(second.group) || first.name.localeCompare(second.name));

/** A name, or a prefix of exactly one name, to its card; anything else matches nothing. */
export const matchCard = (cards: readonly ResponsibilityCard[], wanted: string): ResponsibilityCard | null => {
  const query = wanted.trim().toLowerCase();
  const exact = cards.find((card) => card.name === query);
  if (exact || !query) {
    return exact ?? null;
  }
  const prefixed = cards.filter((card) => card.name.startsWith(query));
  return prefixed.length === 1 ? (prefixed[0] ?? null) : null;
};
