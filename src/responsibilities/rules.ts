import type { TriggerEvent } from '@/heartbeat/inbox';
import type { JobKind } from '@/responsibilities/kinds';
import { DAY_MS, isoMs } from '@/shared/date';
import { ENGAGE, RESPONSIBILITY_STATUS, type Agreement } from '@/responsibilities/schema';
import { lastLine, outcomeMatch } from '../../mods/heartbeat/contract';

export const OUTCOME = {
  quiet: 'quiet',
  changed: 'changed',
  waiting: 'waiting',
  needsYou: 'needs-you',
  error: 'error',
  /** Cut off by its runner going away or the heartbeat turning off, read from why the run ended, never its answer. */
  interrupted: 'interrupted'
} as const;
export type Outcome = (typeof OUTCOME)[keyof typeof OUTCOME];

export const RUN_STATE = {
  idle: 'idle',
  waiting: 'waiting',
  needsYou: 'needs-you',
  error: 'error'
} as const;
export type RunState = (typeof RUN_STATE)[keyof typeof RUN_STATE];

export interface RunRecord {
  /** The run it records, so an end applied twice is recorded once. */
  readonly runId?: string;
  readonly at: string;
  readonly outcome: Outcome;
  readonly line: string;
  readonly report?: string;
  readonly seconds?: number;
}

/** The agent the runner registers right before spawning a run in it; every model run carries one, the heartbeat's own included. */
export interface AgentDef {
  readonly name: string;
  readonly description: string;
  readonly prompt: string;
  readonly tools: readonly string[];
  readonly model?: string;
  readonly omitClaudeMd?: boolean;
}

export const SHELL = { none: 'none', declared: 'declared', engine: 'engine' } as const;
export type Shell = (typeof SHELL)[keyof typeof SHELL];

/**
 * What the runner's guard holds a run, and every agent it starts, to.
 */
export interface Policy {
  readonly tools: readonly string[];
  readonly shell: Shell;
  readonly commands: readonly string[];
  readonly writes: readonly string[];
  readonly grants: readonly string[];
  readonly worktrees: readonly string[];
  /** Of `worktrees`, the operator's own checkouts setup_worktree handed back: this run's to write, never kept or removed. */
  readonly borrowed?: readonly string[];
  /** Set for the web scout: its calls that leave the machine carry no email and none of these names. */
  readonly privateNames?: readonly string[];
  readonly answersDialogs: boolean;
  readonly proposesAs?: string;
}

/** A policy that grants nothing: a card's claim, which no agent runs. */
export const NO_POLICY: Policy = { tools: [], shell: SHELL.none, commands: [], writes: [], grants: [], worktrees: [], answersDialogs: false };

/**
 * One run, live from its start until its end is recorded: what the runner spawns, and the guard holds it to. A card job's
 * run is the tick's own claim on its post, handed to no runner (`runner` is empty).
 */
export interface Run {
  readonly id: string;
  readonly job: string;
  /** Its job's kind when it was admitted, so the queue still counts it after the job's file is gone. */
  readonly kind: JobKind['kind'];
  readonly trigger: string;
  readonly startedAt: string;
  readonly deadlineAt: string;
  /** The token of the runner it was handed to. */
  readonly runner: string;
  readonly agentId?: string;
  readonly agent: { readonly type: string; readonly register?: AgentDef };
  /** The task it starts on, kept only until an agent is attached. */
  readonly prompt?: string;
  readonly policy: Policy;
}

/** The most events one pending slot carries; older ones are dropped and counted. */
export const PENDING_EVENTS_KEPT = 20;

/**
 * A trigger that couldn't start yet: one slot per job, so a job catches up in one run, never a backlog. It carries every
 * event since the job last ran, up to `PENDING_EVENTS_KEPT`, the oldest dropped first.
 */
export interface Pending {
  readonly trigger: string;
  /** The operator, a wake, an event or a chain asked, so it passes the tasks gate and the job's own cap when it starts. */
  readonly force?: true;
  readonly at: string;
  readonly events?: readonly TriggerEvent[];
  readonly dropped?: number;
}

/** One job's runtime state, its entry in the job book (responsibilities/ledger.ts). */
export interface ResponsibilityState {
  readonly state: RunState;
  readonly run?: Run;
  readonly pending?: Pending;
  /** The status its file had at the last tick, so a change the operator made is noticed once. */
  readonly seenStatus?: string;
  /** Its last skip, when a run would have changed nothing. */
  readonly skipped?: { readonly at: string; readonly why: string };
  /** The brain's last refresh start, and whether that start was the one retry of a refresh that never finished. */
  readonly triedAt?: string;
  readonly retried?: boolean;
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

export const HISTORY_KEPT = 20;
const PAUSE_AFTER_REVIEW_DAYS = 7;

/** A run's closing line read as its outcome; anything else, or nothing, is an error carrying what came back. */
export const readOutcome = (answer: string): { readonly outcome: Outcome; readonly text: string } => {
  const last = lastLine(answer);
  const match = outcomeMatch(answer);
  const word = match?.[1]?.toLowerCase();
  const outcome = Object.values(OUTCOME).find((value) => value === word);
  return outcome && match?.[2]
    ? { outcome, text: match[2].trim() }
    : { outcome: OUTCOME.error, text: last ? `no outcome line; it ended: ${last.slice(0, 200)}` : 'no outcome line; it ended with nothing' };
};

export interface RunEnd {
  readonly state: ResponsibilityState;
  /** Whether the operator hears about this run: a card in the inbox, and a notification under the day's cap. */
  readonly notify: boolean;
  /** Whether the run gets a report file and an index line; quiet runs and ongoing waits live in the state only. */
  readonly report: boolean;
  /** The line the operator sees: the outcome's own words, or the stale-wait line. */
  readonly line: string;
}

/**
 * A run's end applied to its responsibility's state. Waiting becomes needs-you once it has lasted `stale-after`, from the
 * first run that waited on the same thing. A pilot's first run always reaches the operator, and so does every run of a
 * job that engages always.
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
  // An interrupted run never reached anyone, so the pilot's first real run still does.
  const firstPilotRun =
    agreement.status === RESPONSIBILITY_STATUS.pilot &&
    !current.history.some((record) => record.outcome !== OUTCOME.interrupted && record.at >= (current.pilotSince ?? ''));
  // Always speaks every run, a quiet one included; on-change only when something changed that it hasn't said before.
  const speaks =
    agreement.engage === ENGAGE.always ||
    (agreement.engage === ENGAGE.onChange && outcome === OUTCOME.changed && text !== current.lastChangedLine);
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
  return {
    state: next,
    line,
    notify: firstPilotRun || alarming || speaks,
    report: alarming || outcome === OUTCOME.changed
  };
};

export const SKIP = { cap: 'cap', homeCap: 'home-cap' } as const;
export type Skip = (typeof SKIP)[keyof typeof SKIP];

/** Whether a due responsibility may run now: under its own and the home's daily caps. */
export const mayRun = (
  agreement: Agreement,
  current: ResponsibilityState,
  homeRunsToday: number,
  homeCap: number,
  day: string
): { readonly ok: true } | { readonly ok: false; readonly skip: Skip } => {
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
