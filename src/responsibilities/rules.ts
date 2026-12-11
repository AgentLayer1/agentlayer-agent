import { DAY_MS, isoMs } from '@/shared/date';
import { ENGAGE, isRunnable, RESPONSIBILITY_STATUS, type Agreement } from '@/responsibilities/schema';

export const OUTCOME = {
  quiet: 'quiet',
  changed: 'changed',
  waiting: 'waiting',
  needsYou: 'needs-you',
  error: 'error'
} as const;
export type Outcome = (typeof OUTCOME)[keyof typeof OUTCOME];

export const RUN_STATE = {
  idle: 'idle',
  running: 'running',
  waiting: 'waiting',
  needsYou: 'needs-you',
  error: 'error'
} as const;
export type RunState = (typeof RUN_STATE)[keyof typeof RUN_STATE];

export interface RunRecord {
  readonly at: string;
  readonly outcome: Outcome;
  readonly line: string;
  readonly report?: string;
  readonly seconds?: number;
}

/** One responsibility's runtime state, its entry in the job book (responsibilities/ledger.ts). */
export interface ResponsibilityState {
  readonly state: RunState;
  readonly since?: string;
  /** When a never-run cron schedule started counting, set the first time the heartbeat sees it runnable. */
  readonly armedAt?: string;
  readonly lastRunAt?: string;
  readonly lastOutcome?: Outcome;
  readonly lastLine?: string;
  readonly lastChangedLine?: string;
  readonly needs?: string;
  readonly waitingOn?: string;
  readonly waitingSince?: string;
  readonly day?: string;
  readonly runsToday: number;
  readonly history: readonly RunRecord[];
  /** The worktrees its runs made and left, so a later run may keep working in them. */
  readonly worktrees?: readonly string[];
  /** What a skip-when-unchanged job last read; while it holds, no run is spent. */
  readonly fingerprint?: string;
  /** When it last went back to pilot, so its first run since reaches the operator as a new pilot's would. */
  readonly pilotSince?: string;
}

export const EMPTY_STATE: ResponsibilityState = { state: RUN_STATE.idle, runsToday: 0, history: [] };

const HISTORY_KEPT = 20;
const LINE_PATTERN = /^(quiet|changed|waiting|needs-you|error)\s*:\s*(.+)$/i;
const PAUSE_AFTER_REVIEW_DAYS = 7;

/** A run's closing line read as its outcome; anything else, or nothing, is an error carrying what came back. */
export const readOutcome = (answer: string): { readonly outcome: Outcome; readonly text: string } => {
  const last = answer.trim().split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? '';
  const match = LINE_PATTERN.exec(last.replace(/^[*_`]+|[*_`]+$/g, ''));
  const word = match?.[1]?.toLowerCase();
  const outcome = Object.values(OUTCOME).find((value) => value === word);
  return outcome && match?.[2]
    ? { outcome, text: match[2].trim() }
    : { outcome: OUTCOME.error, text: last ? `no outcome line; it ended: ${last.slice(0, 200)}` : 'no outcome line; it ended with nothing' };
};

export interface RunEnd {
  readonly state: ResponsibilityState;
  /** Whether the operator hears about this run (subject to the day's notification cap). */
  readonly notify: boolean;
  /** Whether the run gets a report file and an index line; quiet runs and ongoing waits live in the state only. */
  readonly report: boolean;
  /** The line the operator sees: the outcome's own words, or the stale-wait line. */
  readonly line: string;
}

/**
 * A run's end applied to its responsibility's state. Waiting never notifies until it has lasted `stale-after`, from the
 * first run that waited on the same thing; then it becomes needs-you. A pilot's first run always reaches the operator.
 */
export const applyRunEnd = (
  current: ResponsibilityState,
  agreement: Agreement,
  run: { readonly answer: string; readonly at: string; readonly day: string; readonly seconds?: number; readonly report?: string }
): RunEnd => {
  const { outcome, text } = readOutcome(run.answer);
  const sameWait = outcome === OUTCOME.waiting && current.waitingOn === text && current.waitingSince;
  const waitingSince = outcome === OUTCOME.waiting ? (sameWait ? current.waitingSince : run.at) : undefined;
  const stale =
    outcome === OUTCOME.waiting &&
    waitingSince !== undefined &&
    isoMs(run.at) - isoMs(waitingSince) >= agreement.staleAfterMinutes * 60_000;
  const firstPilotRun =
    agreement.status === RESPONSIBILITY_STATUS.pilot && !current.history.some((record) => record.at >= (current.pilotSince ?? ''));
  const changedNews =
    outcome === OUTCOME.changed &&
    (agreement.engage === ENGAGE.always || (agreement.engage === ENGAGE.onChange && text !== current.lastChangedLine));
  const line = stale ? `still waiting on ${text} since ${(waitingSince ?? '').slice(0, 10)}` : text;
  const state: RunState = stale
    ? RUN_STATE.needsYou
    : outcome === OUTCOME.waiting
      ? RUN_STATE.waiting
      : outcome === OUTCOME.needsYou
        ? RUN_STATE.needsYou
        : outcome === OUTCOME.error
          ? RUN_STATE.error
          : RUN_STATE.idle;
  const runsToday = current.day === run.day ? current.runsToday + 1 : 1;
  const record: RunRecord = {
    at: run.at,
    outcome: stale ? OUTCOME.needsYou : outcome,
    line,
    ...(run.report ? { report: run.report } : {}),
    ...(run.seconds !== undefined ? { seconds: run.seconds } : {})
  };
  const next: ResponsibilityState = {
    ...(current.armedAt ? { armedAt: current.armedAt } : {}),
    ...(current.worktrees?.length ? { worktrees: current.worktrees } : {}),
    // A run that failed read nothing worth remembering, so the next one isn't skipped as unchanged.
    ...(current.fingerprint && outcome !== OUTCOME.error ? { fingerprint: current.fingerprint } : {}),
    state,
    lastRunAt: run.at,
    lastOutcome: record.outcome,
    lastLine: line,
    ...(outcome === OUTCOME.changed ? { lastChangedLine: text } : current.lastChangedLine ? { lastChangedLine: current.lastChangedLine } : {}),
    ...(state === RUN_STATE.needsYou ? { needs: line } : {}),
    ...(outcome === OUTCOME.waiting ? { waitingOn: text, waitingSince } : {}),
    day: run.day,
    runsToday,
    history: [record, ...current.history].slice(0, HISTORY_KEPT)
  };
  const alarming = outcome === OUTCOME.needsYou || outcome === OUTCOME.error || stale;
  const silent = agreement.engage === ENGAGE.silent;
  return {
    state: next,
    line,
    notify: firstPilotRun || alarming || (!silent && changedNews),
    report: alarming || outcome === OUTCOME.changed
  };
};

export const SKIP = { cap: 'cap', homeCap: 'home-cap', notRunnable: 'not-runnable' } as const;
export type Skip = (typeof SKIP)[keyof typeof SKIP];

/** Whether a due responsibility may run now: it must be runnable, and under its own and the home's daily caps. */
export const mayRun = (
  agreement: Agreement,
  current: ResponsibilityState,
  homeRunsToday: number,
  homeCap: number,
  day: string
): { readonly ok: true } | { readonly ok: false; readonly skip: Skip } => {
  if (!isRunnable(agreement)) {
    return { ok: false, skip: SKIP.notRunnable };
  }
  if ((current.day === day ? current.runsToday : 0) >= agreement.runsPerDay) {
    return { ok: false, skip: SKIP.cap };
  }
  return homeRunsToday >= homeCap ? { ok: false, skip: SKIP.homeCap } : { ok: true };
};

export const TERM = { running: 'running', reviewDue: 'review-due', pauseForReview: 'pause-for-review', ended: 'ended' } as const;
export type Term = (typeof TERM)[keyof typeof TERM];

/** Where a responsibility stands against its end and review dates on `day`: past `until` it has ended; a review a week overdue pauses it. */
export const termOf = (agreement: Agreement, day: string): Term => {
  if (agreement.until && agreement.until.slice(0, 10) < day) {
    return TERM.ended;
  }
  if (!agreement.review || agreement.review >= day) {
    return TERM.running;
  }
  const overdueDays = Math.floor((isoMs(day) - isoMs(agreement.review)) / DAY_MS);
  return overdueDays >= PAUSE_AFTER_REVIEW_DAYS ? TERM.pauseForReview : TERM.reviewDue;
};
