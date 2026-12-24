import { KINDS, kindOf, type JobKind } from '@/responsibilities/kinds';
import { dayOf, EVENTS_KEPT, jobOf, withJob, type JobBook } from '@/responsibilities/ledger';
import {
  applyRunEnd,
  EMPTY_STATE,
  HISTORY_KEPT,
  mayRun,
  NO_POLICY,
  OUTCOME,
  PENDING_EVENTS_KEPT,
  readOutcome,
  RUN_STATE,
  SKIP,
  TERM,
  termOf,
  type Outcome,
  type ResponsibilityState,
  type Run,
  type RunRecord,
  type Skip
} from '@/responsibilities/rules';
import { nextDue } from '@/responsibilities/schedule';
import { isRunnable, matchesOn, ON_HEARTBEAT, RESPONSIBILITY_STATUS, type Agreement } from '@/responsibilities/schema';
import { TICK_MAX_MS, TICK_STALE_MS } from '../../mods/heartbeat/contract';
import { triggerOf, type HeartbeatEvent, type InboxEntry, type TriggerEvent } from './inbox';

const MINUTE_MS = 60_000;
// How long a brain refresh that never finished, and failed its one retry, waits before the next try.
const REFRESH_RETRY_MS = 6 * 60 * MINUTE_MS;
const GAP_MS = TICK_STALE_MS;
const SETTLE_MS = 2 * MINUTE_MS;
const UNATTACHED_MS = 5 * MINUTE_MS;
const NEXT_MAX_MS = TICK_MAX_MS;
export const BRAIN = 'brain';
const BRAIN_TIMEOUT_MINUTES = 45;
const SCOUT_TIMEOUT_MINUTES = 20;
export const HOME_DAILY_RUNS = 40;
const DAILY_ALERTS = 10;
const PILOT_MS = 14 * 24 * 60 * MINUTE_MS;
const JOB_ENDED = 'job:';
// A model run caught up later than this close to its next slot waits for that slot instead.
const NEAR_SLOT_MS = 60 * MINUTE_MS;

/** The triggers the heartbeat raises itself, beside an event's own kind. */
export const TRIGGER = {
  schedule: 'schedule',
  interval: 'interval',
  retry: 'retry',
  run: 'run',
  wake: 'wake',
  scout: 'scout'
} as const;

/** Why a run's agent ended: it answered, the heartbeat found the run lost, or the heartbeat was turned off. */
const END_REASON = { answer: 'answer', lost: 'lost', off: 'off' } as const;

export const LOST = {
  runner: 'error: the runner stopped mid-run',
  agent: 'error: its agent is gone; the run was lost',
  unattached: 'error: no agent took the run within 5 minutes',
  timedOut: 'error: timed out',
  card: 'error: its card was never posted',
  redefined: 'error: its job changed before the run started'
} as const;

const OFF_LINE = 'error: the heartbeat was turned off';

// The ends that are no fault of the job: the heartbeat turned off, or its runner gone, mid-run. Read from why the run
// ended, never from its text, so no agent's answer can pass for one.
const isInterruption = (reason: string, line: string): boolean =>
  reason === END_REASON.off || (reason === END_REASON.lost && (line === LOST.runner || line === LOST.redefined));

// A scheduled agent job whose run the heartbeat lost (the Mac slept through its deadline, its agent or runner went) gets
// one more try; a retry that is lost is not tried again, and one the engine or the operator stopped isn't either.
const mayRetry = (agreement: Agreement | undefined, run: Run | undefined, reason: string, line: string): boolean =>
  agreement !== undefined &&
  kindOf(agreement).queued &&
  run?.trigger === TRIGGER.schedule &&
  reason === END_REASON.lost &&
  line !== LOST.redefined;

/** The runner as `live/heartbeat/runner.json` records it: live while its beat is fresh. */
export interface RunnerSeen {
  readonly live: boolean;
  readonly token: string;
  readonly beatAt: string;
}

/** What the runner's tab saw since its last tick: its agents, the runs it attached, and the ones that ended. */
export interface Seen {
  readonly token: string;
  /** Every agent of its own still live; required, since a run whose agent isn't listed ends as lost. */
  readonly agents: readonly string[];
  readonly attached?: readonly { readonly runId: string; readonly agentId: string }[];
  /**
   * Each agent that ended, with its closing answer. Only `reason: 'answer'` means it answered; any other reason ends its
   * run as an error.
   */
  readonly ended?: readonly { readonly agentId: string; readonly reason: string; readonly answer: string }[];
  /** Every folder the runner's session can see, from every settings source, whose names the web scout may not carry out. */
  readonly folders?: readonly string[];
  /** Set on the runner's last tick before `/heartbeat off` releases it: every run it holds ends, attached or not. */
  readonly off?: boolean;
}

export interface DecideInput {
  readonly book: JobBook;
  readonly agreements: readonly Agreement[];
  /** Every job a file defines, one that doesn't read included; a job none defines keeps nothing once its run ends. */
  readonly defined: readonly string[];
  readonly events: readonly InboxEntry[];
  readonly runner: RunnerSeen | null;
  readonly seen?: Seen;
  /** The newest activity of any session but the runner's, from every host; null with none. */
  readonly lastUseAt: string | null;
  /** Why the brain should refresh now, '' when it shouldn't, and when it last did. */
  readonly refresh: { readonly refreshedAt: string; readonly why: string };
  readonly syncRunning: boolean;
  readonly notes: { readonly on: boolean; readonly room: number };
  /** What the tasks job reads now; null on a tick that didn't read the sessions (cron's), which leaves the gate to the runner's. */
  readonly tasksFingerprint: string | null;
  readonly lastTickAt: string | null;
  readonly everyMinutes: number;
  readonly now: Date;
  readonly timeZone: string;
}

/** A run to start: the tick builds its agent, brief and policy. */
export interface Start {
  readonly job: string;
  readonly kind: JobKind['kind'];
  readonly trigger: string;
  readonly runId: string;
  readonly startedAt: string;
  readonly deadlineAt: string;
  readonly runner: string;
  /** The events that raised it since the job last ran, for its brief to quote, and how many older ones were dropped. */
  readonly events?: readonly TriggerEvent[];
  readonly dropped?: number;
}

export type Effect =
  | { readonly kind: 'card'; readonly job: string; readonly runId: string }
  | {
      readonly kind: 'report';
      readonly job: string;
      readonly runId: string;
      readonly title: string;
      readonly body: string;
      readonly status: 'findings' | 'critical';
    }
  | {
      readonly kind: 'alert';
      readonly job: string;
      readonly notify: readonly string[];
      readonly title: string;
      readonly body: string;
    }
  | {
      readonly kind: 'result';
      readonly job: string;
      readonly runId: string;
      readonly title: string;
      readonly line: string;
      readonly answer: string;
    }
  | { readonly kind: 'brain-cards' }
  | { readonly kind: 'sweep-cards' }
  | { readonly kind: 'pilot-review'; readonly job: string }
  | { readonly kind: 'dashboard' }
  | {
      readonly kind: 'status';
      readonly job: string;
      readonly status: typeof RESPONSIBILITY_STATUS.paused | typeof RESPONSIBILITY_STATUS.retired;
    }
  | { readonly kind: 'consume'; readonly files: readonly string[] }
  | { readonly kind: 'log'; readonly line: string };

export interface Decision {
  readonly book: JobBook;
  readonly starts: readonly Start[];
  readonly effects: readonly Effect[];
  /** Whether this tick is the live runner's, and when the next one is worth having. */
  readonly answer: { readonly runner: boolean; readonly nextAt: string };
}

interface Acc {
  readonly book: JobBook;
  readonly starts: readonly Start[];
  readonly effects: readonly Effect[];
  readonly chain: readonly string[];
}

interface Ctx {
  readonly input: DecideInput;
  readonly nowMs: number;
  readonly at: string;
  readonly day: string;
  readonly byName: ReadonlyMap<string, Agreement>;
  /** The tick is the live runner's own. */
  readonly fromRunner: boolean;
  /** The last tick was long enough ago that the machine slept or nothing ticked. */
  readonly gap: boolean;
  /** Another session in the home was active within the interval. */
  readonly around: boolean;
}

interface Candidate {
  readonly job: string;
  readonly trigger: string;
  /** Run whatever the gate or the job's own cap says: the operator asked, or the brain just ended. */
  readonly force: boolean;
  /** An inbox event or a chain raised it, so it holds its slot until it can start. */
  readonly holds: boolean;
  /** Every event since the job last ran, the pending slot's and this tick's, at most `PENDING_EVENTS_KEPT`. */
  readonly events?: readonly TriggerEvent[];
  readonly dropped?: number;
}

const ms = (iso: string | undefined | null): number => (iso ? Date.parse(iso) : NaN);

/** The calendar day of `date` in `timeZone`, as YYYY-MM-DD. */
export const dayIn = (date: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

/** Whether a tick that carries `seen` is the live runner's own. */
const fromLiveRunner = (runner: RunnerSeen | null, seen: Seen | undefined): boolean =>
  seen !== undefined && runner?.live === true && seen.token === runner.token;

const ctxOf = (input: DecideInput): Ctx => {
  const nowMs = input.now.getTime();
  return {
    input,
    nowMs,
    at: input.now.toISOString(),
    day: dayIn(input.now, input.timeZone),
    byName: new Map(input.agreements.map((agreement) => [agreement.name, agreement])),
    fromRunner: fromLiveRunner(input.runner, input.seen),
    gap: input.lastTickAt === null || nowMs - ms(input.lastTickAt) > GAP_MS,
    around: input.lastUseAt !== null && nowMs - ms(input.lastUseAt) < input.everyMinutes * MINUTE_MS
  };
};

const kindOfJob = (ctx: Ctx, job: string): JobKind => (job === BRAIN ? KINDS.brain : kindOf(ctx.byName.get(job) ?? {}));

const runIdOf = (ctx: Ctx, job: string): string => `${job}-${ctx.nowMs.toString(36)}`;

const log = (acc: Acc, line: string): Acc => ({ ...acc, effects: [...acc.effects, { kind: 'log', line }] });

const effect = (acc: Acc, item: Effect): Acc => ({ ...acc, effects: [...acc.effects, item] });

const setJob = (acc: Acc, name: string, change: (state: ResponsibilityState) => ResponsibilityState): Acc => ({
  ...acc,
  book: withJob(acc.book, name, change(jobOf(acc.book, name)))
});

const withoutPending = ({ pending: _pending, ...state }: ResponsibilityState): ResponsibilityState => state;

const insideRetryWindow = (triedAt: number, now: number): boolean => now - triedAt < REFRESH_RETRY_MS;

// The last line of a run's answer, its one-line ending, without markdown emphasis.
const closingLine = (answer: string): string =>
  answer
    .split('\n')
    .map((line) => line.replace(/[*_`]/g, '').trim())
    .filter(Boolean)
    .at(-1) ?? '';

const isLive = (acc: Acc, name: string): boolean =>
  jobOf(acc.book, name).run !== undefined || acc.starts.some((start) => start.job === name);

// The scout reports what it sent, not a quiet/changed line; its outcome is read from that line.
const scoutAnswer = (answer: string): string => {
  if (/^(quiet|changed|waiting|needs-you|error)\s*:/i.test(closingLine(answer))) {
    return answer;
  }
  const line = closingLine(answer) || 'done';
  return `${/^sent [1-9]/i.test(line) ? 'changed' : 'quiet'}: ${line}`;
};

// A job no file defines (the brain, or one whose file went while it ran) is recorded with the outcome its answer gives.
const builtInEnd = (
  state: ResponsibilityState,
  answer: string,
  reason: string,
  record: Omit<RunRecord, 'outcome' | 'line'>
): ResponsibilityState => {
  const line = closingLine(answer) || 'done';
  const failed = reason !== END_REASON.answer || /^error\s*:/i.test(line);
  const outcome: Outcome = failed ? OUTCOME.error : /^quiet\s*:/i.test(line) ? OUTCOME.quiet : OUTCOME.changed;
  return {
    ...state,
    state: failed ? RUN_STATE.error : RUN_STATE.idle,
    lastRunAt: record.at,
    lastOutcome: outcome,
    lastLine: line,
    history: [{ ...record, outcome, line }, ...state.history].slice(0, 20)
  };
};

// Only an agent that answered speaks for its run; any other end is an error, in its own words when it gave an error line.
const endedAnswer = (answer: string, reason: string): string =>
  reason === END_REASON.answer || /^error\s*:/i.test(closingLine(answer)) ? answer : `error: the run stopped (${reason})`;

const withoutRun = (state: ResponsibilityState, runId: string): ResponsibilityState => {
  if (state.run?.id !== runId) {
    return state;
  }
  const { run: _run, ...rest } = state;
  return rest;
};

// One run's end recorded: its outcome by its job's rules, its report and alert as effects, and the chain event it
// raises. An end whose run the book already recorded only lets go of that run, if it is still held.
const recordEnded = (
  acc: Acc,
  ctx: Ctx,
  name: string,
  runId: string,
  startedAt: string,
  answer: string,
  reason: string
): Acc => {
  const held = jobOf(acc.book, name);
  const state = withoutRun(held, runId);
  if (state.history.some((record) => record.runId === runId)) {
    return state === held ? acc : { ...acc, book: withJob(acc.book, name, state) };
  }
  const seconds = Math.max(0, Math.round((ctx.nowMs - ms(startedAt)) / 1000));
  const agreement = ctx.byName.get(name);
  const carried = {
    ...(state.run ? { run: state.run } : {}),
    ...(state.seenStatus ? { seenStatus: state.seenStatus } : {}),
    ...(state.pending ? { pending: state.pending } : {}),
    ...(state.triedAt ? { triedAt: state.triedAt, retried: state.retried ?? false } : {}),
    ...(state.pilotSince ? { pilotSince: state.pilotSince } : {}),
    ...(state.pilotAskedAt ? { pilotAskedAt: state.pilotAskedAt } : {})
  };
  // An interrupted run leaves the job as it was, says so, and runs again on its schedule: no card, alert or report, and
  // it never counts toward the job's runs today. A run that gets another try ends the same way, its retry in the slot.
  const retries = mayRetry(agreement, held.run?.id === runId ? held.run : undefined, reason, answer);
  if (retries || isInterruption(reason, answer)) {
    const line = readOutcome(endedAnswer(answer, reason)).text;
    const ended: ResponsibilityState = {
      ...state,
      ...carried,
      lastRunAt: ctx.at,
      lastOutcome: OUTCOME.interrupted,
      lastLine: `interrupted: ${line}${retries ? '; trying once more' : ''}`,
      ...(retries ? { pending: state.pending ?? { trigger: TRIGGER.retry, at: ctx.at } } : {}),
      history: [{ runId, at: ctx.at, seconds, outcome: OUTCOME.interrupted, line }, ...state.history].slice(0, HISTORY_KEPT)
    };
    return { ...acc, book: withJob(acc.book, name, ended), chain: [...acc.chain, `job:${name}:${OUTCOME.interrupted}`] };
  }
  if (!agreement) {
    const ended = { ...builtInEnd(state, answer, reason, { runId, at: ctx.at, seconds }), ...carried };
    const outcome = ended.lastOutcome ?? OUTCOME.error;
    const next = { ...acc, book: withJob(acc.book, name, ended), chain: [...acc.chain, `job:${name}:${outcome}`] };
    return name === BRAIN ? effect(effect(next, { kind: 'brain-cards' }), { kind: 'dashboard' }) : next;
  }
  const kind = kindOf(agreement);
  const said =
    reason === END_REASON.answer && kind.kind === KINDS.scout.kind ? scoutAnswer(answer) : endedAnswer(answer, reason);
  const end = applyRunEnd(state, agreement, { answer: said, at: ctx.at, day: ctx.day, seconds });
  const fingerprint =
    kind.kind === KINDS.tasks.kind && end.state.lastOutcome !== OUTCOME.error && ctx.input.tasksFingerprint !== null
      ? { fingerprint: ctx.input.tasksFingerprint }
      : end.state.fingerprint
        ? { fingerprint: end.state.fingerprint }
        : {};
  const ended: ResponsibilityState = {
    ...end.state,
    ...carried,
    ...fingerprint,
    history: end.state.history.map((record, index) => (index === 0 ? { runId, ...record } : record))
  };
  const outcome = ended.lastOutcome ?? OUTCOME.error;
  const alarming = ended.state === RUN_STATE.needsYou || ended.state === RUN_STATE.error;
  const alertsSoFar = acc.effects.filter((item) => item.kind === 'alert').length;
  const withEnd: Acc = {
    ...acc,
    book: withJob(acc.book, name, ended),
    effects: end.endsJob ? [...acc.effects, { kind: 'status', job: name, status: end.endsJob }] : acc.effects,
    // A run another job's end started raises none of its own, so jobs that listen to each other can't go round.
    chain: held.run?.trigger.startsWith(JOB_ENDED) ? acc.chain : [...acc.chain, `job:${name}:${outcome}`]
  };
  const reported =
    end.report && (!kind.builtIn || alarming)
      ? effect(withEnd, {
          kind: 'report',
          job: name,
          runId,
          title: `${agreement.title}: ${end.line}`,
          body: said,
          status: alarming ? 'critical' : 'findings'
        })
      : withEnd;
  const alerted =
    end.notify && dayOf(acc.book, ctx.day).notifications + alertsSoFar < DAILY_ALERTS
      ? effect(reported, { kind: 'alert', job: name, notify: agreement.notify, title: agreement.title, body: end.line })
      : reported;
  // A run that speaks leaves a card in the inbox, uncapped, unless its job's whole work is posting a card.
  const resulted =
    end.notify && !kind.postsCard
      ? effect(alerted, { kind: 'result', job: name, runId, title: agreement.title, line: end.line, answer: said })
      : alerted;
  return kind.builtIn ? effect(resulted, { kind: 'dashboard' }) : resulted;
};

// An operator's status change, noticed against the status the last tick saw: back from paused answers the pause's
// question; back to pilot makes its next run reach the operator again.
const noticeStatus = (acc: Acc, ctx: Ctx, agreement: Agreement): Acc => {
  const state = jobOf(acc.book, agreement.name);
  const before = state.seenStatus;
  if (before === agreement.status) {
    return acc;
  }
  const { needs, lastLine, ...rest } = state;
  const resumed =
    before === RESPONSIBILITY_STATUS.paused && isRunnable(agreement) && needs !== undefined
      ? { ...rest, state: RUN_STATE.idle, ...(lastLine !== undefined && lastLine !== needs ? { lastLine } : {}) }
      : state;
  const piloted = agreement.status === RESPONSIBILITY_STATUS.pilot ? { ...resumed, pilotSince: ctx.at } : resumed;
  return setJob(acc, agreement.name, () => ({ ...piloted, seenStatus: agreement.status }));
};

// A pilot with no review date is asked about two weeks in, so none stays on trial for good. It is asked for on each tick
// until its card is posted, which records it. One already on trial before its start was kept counts from now.
const reviewPilot = (acc: Acc, ctx: Ctx, agreement: Agreement): Acc => {
  if (agreement.status !== RESPONSIBILITY_STATUS.pilot || agreement.review || agreement.until) {
    return acc;
  }
  const { pilotSince, pilotAskedAt } = jobOf(acc.book, agreement.name);
  if (!pilotSince) {
    return setJob(acc, agreement.name, (state) => ({ ...state, pilotSince: ctx.at }));
  }
  const isAsked = ms(pilotAskedAt) >= ms(pilotSince);
  return !isAsked && ctx.nowMs - ms(pilotSince) >= PILOT_MS ? effect(acc, { kind: 'pilot-review', job: agreement.name }) : acc;
};

// Past `until` a job retires; a week past its review it pauses and says so, so nothing runs forever unreviewed.
const applyTerm = (acc: Acc, ctx: Ctx, agreement: Agreement): Acc => {
  if (!isRunnable(agreement)) {
    return acc;
  }
  const term = termOf(agreement, ctx.day);
  if (term === TERM.ended) {
    return setJob(
      effect(acc, { kind: 'status', job: agreement.name, status: RESPONSIBILITY_STATUS.retired }),
      agreement.name,
      (state) => ({ ...state, seenStatus: RESPONSIBILITY_STATUS.retired })
    );
  }
  if (term !== TERM.pauseForReview) {
    return acc;
  }
  const needs = `paused: its review was due ${agreement.review ?? ''}; give it a new review date to switch it back on`;
  return setJob(effect(acc, { kind: 'status', job: agreement.name, status: RESPONSIBILITY_STATUS.paused }), agreement.name, (state) => ({
    ...state,
    state: RUN_STATE.needsYou,
    needs,
    lastLine: needs,
    seenStatus: RESPONSIBILITY_STATUS.paused
  }));
};

const RUNS_IN_TERM: ReadonlySet<string> = new Set([TERM.running, TERM.reviewDue]);

const inTerm = (agreement: Agreement, day: string): boolean =>
  isRunnable(agreement) && RUNS_IN_TERM.has(termOf(agreement, day));

const inTermOf = (ctx: Ctx, kind: JobKind['kind']): Agreement | undefined =>
  [...ctx.byName.values()].find((agreement) => kindOf(agreement).kind === kind && inTerm(agreement, ctx.day));

// A job that no longer runs (paused, retired, out of term, or its file gone) drops what waited for it.
const dropStalePending = (acc: Acc, ctx: Ctx): Acc =>
  Object.entries(acc.book.jobs)
    .filter(([name, state]) => {
      const agreement = ctx.byName.get(name);
      return name !== BRAIN && state.pending !== undefined && !(agreement && inTerm(agreement, ctx.day));
    })
    .reduce((next, [name]) => setJob(next, name, withoutPending), acc);

// The jobs a file defines, the brain (which has none), and any other only while a run of it is live.
const withoutGone = (jobs: JobBook['jobs'], defined: readonly string[]): JobBook['jobs'] => {
  const named = new Set([...defined, BRAIN]);
  return Object.fromEntries(Object.entries(jobs).filter(([name, state]) => named.has(name) || state.run !== undefined));
};

const isScheduled = (agreement: Agreement): boolean => agreement.schedule !== '' && agreement.schedule !== ON_HEARTBEAT;

const dueAt = (ctx: Ctx, agreement: Agreement, state: ResponsibilityState): number => {
  const due = isScheduled(agreement) ? nextDue(agreement.schedule, state, ctx.input.now, ctx.input.timeZone) : null;
  return due ? due.getTime() : Infinity;
};

// How long until a model job's next slot, when that is near enough for a late run to wait for it; null when it isn't.
// Slots an hour apart or less are never waited for: the next would always be near, and the job would never run.
const nearSlotIn = (ctx: Ctx, agreement: Agreement): number | null => {
  const slotAfter = (time: number): number => dueAt(ctx, agreement, { ...EMPTY_STATE, lastRunAt: new Date(time).toISOString() });
  const next = slotAfter(ctx.nowMs);
  const isNear = kindOf(agreement).queued && next - ctx.nowMs < NEAR_SLOT_MS && slotAfter(next) - next > NEAR_SLOT_MS;
  return isNear ? next - ctx.nowMs : null;
};

// A brief missed yesterday and caught up at 06:50 would only be written again at 07:00. A run on time is never late by
// more than the wait to its next slot.
const waitsForNextSlot = (ctx: Ctx, agreement: Agreement, due: number): boolean => {
  const wait = nearSlotIn(ctx, agreement);
  return wait !== null && ctx.nowMs - due > wait;
};

const settlingIn = (book: JobBook, ctx: Ctx): boolean => book.settleUntil !== undefined && ms(book.settleUntil) > ctx.nowMs;

const lostLine = (ctx: Ctx, settling: boolean, { job, kind, runner, agentId, startedAt, deadlineAt }: Run): string | null => {
  // A run no agent has taken yet never starts on a brief its job no longer gives, as after an update made it code.
  if (agentId === undefined && kindOfJob(ctx, job).kind !== kind) {
    return LOST.redefined;
  }
  // A card's claim is the tick's own, handed to no runner: only the clock ends it.
  if (KINDS[kind].postsCard) {
    return ctx.nowMs - ms(startedAt) > UNATTACHED_MS ? LOST.card : null;
  }
  const { runner: live, seen } = ctx.input;
  const ownRunner = live?.live === true && runner === live.token;
  // While settling after a gap the runner may not have beaten yet, so only the clocks end a run.
  if (!ownRunner && !settling) {
    return LOST.runner;
  }
  if (ownRunner && ctx.fromRunner && agentId !== undefined && seen?.agents.includes(agentId) !== true) {
    return LOST.agent;
  }
  if (ctx.nowMs > ms(deadlineAt)) {
    return LOST.timedOut;
  }
  return agentId === undefined && ctx.nowMs - ms(startedAt) > UNATTACHED_MS ? LOST.unattached : null;
};

const attach = (acc: Acc, seen: Seen): Acc =>
  Object.entries(acc.book.jobs).reduce((next, [name, state]) => {
    const run = state.run;
    const attached = run && !run.agentId ? seen.attached?.find((item) => item.runId === run.id) : undefined;
    if (!run || !attached) {
      return next;
    }
    const { prompt: _prompt, ...rest } = run;
    return setJob(next, name, (current) => ({ ...current, run: { ...rest, agentId: attached.agentId } }));
  }, acc);

const endSeen = (acc: Acc, ctx: Ctx, seen: Seen): Acc =>
  (seen.ended ?? []).reduce((next, ended) => {
    const found = Object.entries(next.book.jobs).find(([, state]) => state.run?.agentId === ended.agentId);
    const run = found?.[1].run;
    return found && run
      ? recordEnded(next, ctx, found[0], run.id, run.startedAt, ended.answer, ended.reason)
      : next;
  }, acc);

// The runner's last tick before off ends every run it holds, attached or not, so none waits on a spawn that never comes.
const endOff = (acc: Acc, ctx: Ctx, seen: Seen): Acc =>
  Object.entries(acc.book.jobs).reduce((next, [name, state]) => {
    const run = state.run;
    return run && run.runner === seen.token
      ? log(
          recordEnded(next, ctx, name, run.id, run.startedAt, OFF_LINE, END_REASON.off),
          `${name}: ${OFF_LINE}`
        )
      : next;
  }, acc);

const endLost = (acc: Acc, ctx: Ctx): Acc =>
  Object.entries(acc.book.jobs).reduce((next, [name, state]) => {
    const run = state.run;
    const line = run ? lostLine(ctx, settlingIn(acc.book, ctx), run) : null;
    return run && line
      ? log(
          recordEnded(next, ctx, name, run.id, run.startedAt, line, END_REASON.lost),
          `${name}: ${line}`
        )
      : next;
  }, acc);

// The brain's last try came after its last refresh, so it never finished, and it is still inside the retry window.
const unfinishedTry = (ctx: Ctx, state: ResponsibilityState): boolean =>
  ms(state.triedAt) > (ms(ctx.input.refresh.refreshedAt) || 0) && insideRetryWindow(ms(state.triedAt), ctx.nowMs);

const brainMayTry = (ctx: Ctx, state: ResponsibilityState): boolean => !(unfinishedTry(ctx, state) && state.retried === true);

const brainDue = (ctx: Ctx, state: ResponsibilityState): boolean =>
  ctx.input.refresh.why !== '' && !ctx.input.syncRunning && brainMayTry(ctx, state);

const eventsOf = ({ events, dropped }: Pick<Candidate, 'events' | 'dropped'>): Pick<Candidate, 'events' | 'dropped'> => ({
  ...(events?.length ? { events } : {}),
  ...(dropped ? { dropped } : {})
});

// The slot keeps one catch-up, from when it first waited, with the strongest trigger and whether anything forced it; a
// candidate with events carries the slot's and its own.
const hold = (acc: Acc, ctx: Ctx, candidate: Candidate): Acc =>
  candidate.holds
    ? setJob(acc, candidate.job, (state) => ({
        ...state,
        pending: {
          trigger: strongest(state.pending?.trigger, candidate.trigger),
          ...(candidate.force || state.pending?.force ? { force: true } : {}),
          at: state.pending?.at ?? ctx.at,
          ...eventsOf(candidate.events?.length ? candidate : (state.pending ?? {}))
        }
      }))
    : acc;

// Why a cap held a job, as its card says it.
const CAP_WORDS: Readonly<Record<Skip, string>> = {
  [SKIP.cap]: "today's runs are used up",
  [SKIP.homeCap]: "the home's runs for today are used up"
};

const capWhy = (skip: Skip): string => CAP_WORDS[skip];

const CAP_WHYS: ReadonlySet<string> = new Set(Object.values(SKIP).map(capWhy));

const skippedToday = (ctx: Ctx, state: ResponsibilityState): boolean =>
  state.skipped !== undefined && dayIn(new Date(state.skipped.at), ctx.input.timeZone) === ctx.day;

const cappedToday = (ctx: Ctx, state: ResponsibilityState): boolean =>
  skippedToday(ctx, state) && CAP_WHYS.has(state.skipped?.why ?? '');

// The same skip already recorded today changes nothing, so a job held by its cap leaves the book alone each tick.
const recordSkip = (acc: Acc, ctx: Ctx, name: string, why: string): Acc => {
  const state = jobOf(acc.book, name);
  if (state.skipped?.why === why && skippedToday(ctx, state)) {
    return acc;
  }
  return log(
    setJob(acc, name, (current) => ({ ...current, lastLine: `skipped: ${why}`, skipped: { at: ctx.at, why } })),
    `${name}: skipped, ${why}`
  );
};

const skip = (acc: Acc, ctx: Ctx, name: string, why: string): Acc =>
  recordSkip(jobOf(acc.book, name).pending ? setJob(acc, name, withoutPending) : acc, ctx, name, why);

const timeoutOf = (ctx: Ctx, name: string): number => {
  const { kind } = kindOfJob(ctx, name);
  if (kind === KINDS.brain.kind) {
    return BRAIN_TIMEOUT_MINUTES;
  }
  return kind === KINDS.scout.kind ? SCOUT_TIMEOUT_MINUTES : (ctx.byName.get(name)?.timeoutMinutes ?? 15);
};

const start = (acc: Acc, ctx: Ctx, candidate: Candidate, token: string): Acc => {
  const { job } = candidate;
  const kind = kindOfJob(ctx, job);
  const runId = runIdOf(ctx, job);
  const begun: Acc = {
    ...acc,
    starts: [
      ...acc.starts,
      {
        job,
        kind: kind.kind,
        trigger: candidate.trigger,
        runId,
        startedAt: ctx.at,
        deadlineAt: new Date(ctx.nowMs + timeoutOf(ctx, job) * MINUTE_MS).toISOString(),
        runner: token,
        ...eventsOf(candidate)
      }
    ],
    chain: [...acc.chain, `job:${job}:started`]
  };
  const counted = kind.queued
    ? {
        ...begun,
        book: { ...begun.book, day: { ...dayOf(begun.book, ctx.day), runs: dayOf(begun.book, ctx.day).runs + 1 } }
      }
    : begun;
  const brainTry = job === BRAIN ? { triedAt: ctx.at, retried: unfinishedTry(ctx, jobOf(counted.book, job)) } : {};
  return setJob(counted, job, (state) => ({ ...withoutPending(state), ...brainTry }));
};

// A card job's claim on its post, keyed by the job and the slot it came due in. Held in the book until its end is
// recorded, so another tick sees the card taken; one whose post never ended is ended by the clock.
const claimCard = (acc: Acc, ctx: Ctx, candidate: Candidate, agreement: Agreement | undefined): Acc => {
  const { job } = candidate;
  const slot = Math.min(agreement ? dueAt(ctx, agreement, jobOf(acc.book, job)) : ctx.nowMs, ctx.nowMs);
  const claim: Run = {
    id: `${job}-${slot.toString(36)}`,
    job,
    kind: agreement ? kindOf(agreement).kind : KINDS.card.kind,
    trigger: candidate.trigger,
    startedAt: ctx.at,
    deadlineAt: new Date(ctx.nowMs + UNATTACHED_MS).toISOString(),
    runner: '',
    agent: { type: '' },
    policy: NO_POLICY
  };
  return setJob(effect(acc, { kind: 'card', job, runId: claim.id }), job, (state) => ({ ...withoutPending(state), run: claim }));
};

// Whether an agreement job other than `job` holds the queue: a live run admitted as queued, whether or not its file is
// still there, or one this tick starts.
const queueHeld = (acc: Acc, job: string): boolean =>
  Object.entries(acc.book.jobs).some(([name, state]) => name !== job && state.run !== undefined && KINDS[state.run.kind].queued) ||
  acc.starts.some((start) => start.job !== job && KINDS[start.kind].queued);

// Admission: one live run per job, agreement jobs one at a time, only the scout beside the brain, the caps, the tasks
// gate, and model work only in the live runner's own tick. A card job needs no model, so neither settling nor the brain
// holds it. What can't start yet keeps its one slot; a cap keeps a slot that carries events, so none is lost to it.
const admit = (acc: Acc, ctx: Ctx, candidate: Candidate): Acc => {
  const { job } = candidate;
  const agreement = ctx.byName.get(job);
  const kind = kindOfJob(ctx, job);
  const readsTasks = kind.kind === KINDS.tasks.kind;
  const state = jobOf(acc.book, job);
  const { runner, seen } = ctx.input;
  const settling = settlingIn(acc.book, ctx);
  const besideBrain = kind.kind === KINDS.scout.kind || kind.kind === KINDS.brain.kind;
  const waitsForModel = !kind.postsCard && (settling || (isLive(acc, BRAIN) && !besideBrain));
  if (waitsForModel || isLive(acc, job) || (kind.queued && queueHeld(acc, job))) {
    return hold(acc, ctx, candidate);
  }
  if (agreement && (kind.queued || kind.postsCard || (readsTasks && !candidate.force))) {
    // Run now is the operator asking, so the job's own daily runs don't hold it; the home's still do.
    const capped = mayRun(
      candidate.trigger === TRIGGER.run ? { ...agreement, runsPerDay: Infinity } : agreement,
      state,
      kind.queued ? dayOf(acc.book, ctx.day).runs : 0,
      kind.queued ? HOME_DAILY_RUNS : Infinity,
      ctx.day
    );
    if (!capped.ok) {
      const why = capWhy(capped.skip);
      return candidate.events?.length ? recordSkip(hold(acc, ctx, candidate), ctx, job, why) : skip(acc, ctx, job, why);
    }
  }
  if (readsTasks && !candidate.force) {
    if (ctx.input.tasksFingerprint === null) {
      return hold(acc, ctx, candidate);
    }
    if (ctx.input.tasksFingerprint === state.fingerprint) {
      return skip(acc, ctx, job, `nothing changed since ${state.lastRunAt ?? 'the last run'}`);
    }
  }
  if (kind.postsCard) {
    return claimCard(acc, ctx, candidate, agreement);
  }
  if (!ctx.fromRunner || !runner || seen?.off === true) {
    return hold(acc, ctx, candidate);
  }
  return start(acc, ctx, candidate, runner.token);
};

// A Run now with no data says nothing its trigger doesn't; any other event is quoted in the brief.
const quoted = (event: HeartbeatEvent): TriggerEvent[] => (event.kind === TRIGGER.run && !event.data ? [] : [triggerOf(event)]);

// The events for one job, oldest first: those that name it, and those its `on:` matches.
// An event carrying data goes only to a job whose brief quotes it; the scout's input stays public, a card has no brief.
const eventsFor = (events: readonly InboxEntry[], agreement: Agreement): InboxEntry[] =>
  events.filter(
    ({ event }) =>
      (event.data === undefined || kindOf(agreement).quotesEvents) &&
      (event.job === undefined ? agreement.on.length > 0 && matchesOn(agreement.on, event.kind) : event.job === agreement.name)
  );

// Which trigger a job keeps when several raised it: Run now, then any event or chain, then the clocks; the first on a tie.
const triggerRank = (trigger: string): number =>
  trigger === TRIGGER.run ? 0 : trigger === TRIGGER.interval ? 2 : trigger === TRIGGER.schedule ? 3 : 1;

const strongest = (...triggers: readonly (string | undefined)[]): string =>
  triggers
    .filter((trigger): trigger is string => trigger !== undefined)
    .reduce((best, trigger) => (triggerRank(trigger) < triggerRank(best) ? trigger : best), TRIGGER.schedule);

// This tick's events for a job joined to what its slot already carries, keeping the newest `PENDING_EVENTS_KEPT`.
const triggeredBy = (state: ResponsibilityState, agreement: Agreement, entries: readonly InboxEntry[]): Candidate | null => {
  const { pending } = state;
  const raised = entries.find(({ event }) => event.kind === TRIGGER.run) ?? entries[0];
  if (!pending && !raised) {
    return null;
  }
  const all = [...(pending?.events ?? []), ...entries.flatMap(({ event }) => quoted(event))];
  const events = all.slice(-PENDING_EVENTS_KEPT);
  const trigger = strongest(pending?.trigger, raised?.event.kind);
  return {
    job: agreement.name,
    trigger,
    force: raised !== undefined || pending?.force === true,
    holds: true,
    ...eventsOf({ events, dropped: (pending?.dropped ?? 0) + all.length - events.length })
  };
};

// The interval jobs: on a wake, or each interval while the home is in use, the brain when its reasons hold, else tasks.
// The interval's clock, like a schedule's, never raises a job already running; a wake does, and waits in its slot.
const intervalCandidates = (acc: Acc, ctx: Ctx, woke: boolean, forced: boolean): Candidate[] => {
  if (!woke || isLive(acc, BRAIN)) {
    return [];
  }
  const trigger = forced ? TRIGGER.wake : TRIGGER.interval;
  const tasks = inTermOf(ctx, KINDS.tasks.kind);
  if (brainDue(ctx, jobOf(acc.book, BRAIN))) {
    return [{ job: BRAIN, trigger, force: forced, holds: true }];
  }
  return tasks && (forced || !isLive(acc, tasks.name)) ? [{ job: tasks.name, trigger, force: forced, holds: true }] : [];
};

const chained = (acc: Acc, ctx: Ctx, scoutAsked: boolean): Candidate[] => {
  const raised = acc.chain;
  const scout = inTermOf(ctx, KINDS.scout.kind);
  const tasks = inTermOf(ctx, KINDS.tasks.kind);
  const brainStarted = raised.includes(`job:${BRAIN}:started`);
  const brainEnded = raised.some((event) => event.startsWith(`job:${BRAIN}:`) && event !== `job:${BRAIN}:started`);
  const notesRoom = ctx.input.notes.on && ctx.input.notes.room > 0;
  return [
    ...(scout && notesRoom && (brainStarted || scoutAsked)
      ? [
          {
            job: scout.name,
            trigger: brainStarted ? `job:${BRAIN}:started` : TRIGGER.scout,
            force: true,
            holds: scoutAsked
          }
        ]
      : []),
    ...(tasks && brainEnded ? [{ job: tasks.name, trigger: `job:${BRAIN}:ended`, force: true, holds: true }] : [])
  ];
};

const merge = (one: Candidate, two: Candidate): Candidate => {
  const all = [...(one.events ?? []), ...(two.events ?? [])];
  const events = all.slice(-PENDING_EVENTS_KEPT);
  return {
    job: one.job,
    trigger: strongest(one.trigger, two.trigger),
    force: one.force || two.force,
    holds: one.holds || two.holds,
    ...eventsOf({ events, dropped: (one.dropped ?? 0) + (two.dropped ?? 0) + all.length - events.length })
  };
};

// Every cause of one job made one candidate, so admission decides each job once and no event misses its run or slot.
const byJob = (candidates: readonly Candidate[]): Candidate[] => [
  ...candidates
    .reduce((jobs, candidate) => {
      const was = jobs.get(candidate.job);
      return new Map(jobs).set(candidate.job, was ? merge(was, candidate) : candidate);
    }, new Map<string, Candidate>())
    .values()
];

const nextAtOf = (acc: Acc, ctx: Ctx): string => {
  const { everyMinutes } = ctx.input;
  const interval = ctx.around && acc.book.wokeAt ? ms(acc.book.wokeAt) + everyMinutes * MINUTE_MS : Infinity;
  const schedules = [...ctx.byName.values()]
    .filter(
      (agreement) =>
        inTerm(agreement, ctx.day) && !isLive(acc, agreement.name) && !cappedToday(ctx, jobOf(acc.book, agreement.name))
    )
    .map((agreement) => dueAt(ctx, agreement, jobOf(acc.book, agreement.name)));
  const runs = Object.values(acc.book.jobs).flatMap((state) =>
    state.run ? [ms(state.run.deadlineAt), ...(state.run.agentId ? [] : [ms(state.run.startedAt) + UNATTACHED_MS])] : []
  );
  const soonest = Math.min(interval, ms(acc.book.settleUntil) || Infinity, ...schedules, ...runs);
  // No floor: the runner checks this only on its minute pulse, so anything due sooner is taken at the next one.
  return new Date(Math.min(soonest, ctx.nowMs + NEXT_MAX_MS)).toISOString();
};

/**
 * The heartbeat's one decision, with no I/O and no clock: the job book after this tick, the runs to start, and what the
 * shell must do. Its rules: settling after sleep, the interval jobs while the home is in use, the brain's reasons and its
 * one retry, the chain (scout on the brain's start, tasks on its end), schedules, Run now and `on:` events, terms, caps,
 * admission, lost runs and ends applied by run id.
 */
export const decide = (input: DecideInput): Decision => {
  const { book, events, seen } = input;
  const ctx = ctxOf(input);
  const known = new Set(book.events);
  const fresh = events.filter(
    ({ event }, index) => !known.has(event.id) && events.findIndex((other) => other.event.id === event.id) === index
  );
  const repeats = events.filter((entry) => !fresh.includes(entry));
  const settleUntil = ctx.gap ? new Date(ctx.nowMs + SETTLE_MS).toISOString() : book.settleUntil;
  // Only the runner's last tick before a deliberate off marks it; any tick after, cron's included, clears it.
  const offAt = ctx.fromRunner && seen?.off === true ? ctx.at : undefined;
  const { settleUntil: _settle, offAt: _off, ...rest } = book;
  const marked: JobBook = {
    ...rest,
    ...(settleUntil !== undefined && ms(settleUntil) > ctx.nowMs ? { settleUntil } : {}),
    ...(offAt ? { offAt } : {})
  };
  const begin: Acc = {
    book: marked,
    starts: [],
    effects: [
      ...repeats.map((entry): Effect => ({ kind: 'log', line: `dropped a repeat of event ${entry.event.id}` })),
      ...(seen && !ctx.fromRunner
        ? [{ kind: 'log', line: "a tick from a runner that isn't the live one changed none of its runs" } as const]
        : []),
      ...(ctx.gap ? [{ kind: 'log', line: 'woke after a gap; no model work starts for 2 minutes' } as const] : [])
    ],
    chain: []
  };
  const statuses = input.agreements.reduce(
    (acc, agreement) => reviewPilot(applyTerm(noticeStatus(acc, ctx, agreement), ctx, agreement), ctx, agreement),
    begin
  );
  const armed = input.agreements
    .filter((agreement) => inTerm(agreement, ctx.day) && isScheduled(agreement))
    .reduce(
      (acc, agreement) =>
        jobOf(acc.book, agreement.name).lastRunAt || jobOf(acc.book, agreement.name).armedAt
          ? acc
          : setJob(acc, agreement.name, (state) => ({ ...state, armedAt: ctx.at })),
      dropStalePending(statuses, ctx)
    );
  const seenEnded = seen && ctx.fromRunner ? endSeen(attach(armed, seen), ctx, seen) : armed;
  const ended = endLost(seen?.off === true && ctx.fromRunner ? endOff(seenEnded, ctx, seen) : seenEnded, ctx);
  // A job this tick just ended or paused is over, whatever its file said when the tick began.
  const over = new Set(ended.effects.flatMap((item) => (item.kind === 'status' ? [item.job] : [])));
  const running = input.agreements.filter((agreement) => inTerm(agreement, ctx.day) && !over.has(agreement.name));
  const wake = fresh.find(({ event }) => event.job === undefined && event.kind === TRIGGER.wake);
  const scoutAsk = fresh.find(({ event }) => event.job === undefined && event.kind === TRIGGER.scout);
  const intervalDue = !ended.book.wokeAt || ctx.nowMs - ms(ended.book.wokeAt) >= input.everyMinutes * MINUTE_MS;
  const settling = ended.book.settleUntil !== undefined;
  // A wake while settling still comes due: admission holds it in the slot until settling ends.
  const woke = wake !== undefined || (ctx.around && intervalDue && !settling);
  const awake: Acc = woke ? effect({ ...ended, book: { ...ended.book, wokeAt: ctx.at } }, { kind: 'sweep-cards' }) : ended;
  // A lost run's retry gives way to a slot about to come; one that waits on an event as well keeps its place.
  const spared = running.reduce((acc, agreement) => {
    const { pending } = jobOf(acc.book, agreement.name);
    return pending?.trigger === TRIGGER.retry && !pending.events?.length && nearSlotIn(ctx, agreement) !== null
      ? setJob(acc, agreement.name, withoutPending)
      : acc;
  }, awake);
  // Another job's end (`job:<name>:changed`) starts a job whose `on:` names it; a job's own never starts it again.
  const endingFor = (agreement: Agreement): string | undefined =>
    awake.chain.find((kind) => kind.startsWith(JOB_ENDED) && !kind.startsWith(`${JOB_ENDED}${agreement.name}:`) && matchesOn(agreement.on, kind));
  // A schedule's clock raises only a job with no live run: one still running would otherwise queue the slot it runs.
  const triggered = running.flatMap((agreement): Candidate[] => {
    const state = jobOf(spared.book, agreement.name);
    const candidate = triggeredBy(state, agreement, eventsFor(fresh, agreement));
    const ending = endingFor(agreement);
    if (candidate || ending) {
      return [
        ...(candidate ? [candidate] : []),
        ...(ending ? [{ job: agreement.name, trigger: ending, force: false, holds: true }] : [])
      ];
    }
    const kind = kindOf(agreement);
    const due = dueAt(ctx, agreement, state);
    return (kind.queued || kind.postsCard) && state.run === undefined && due <= ctx.nowMs && !waitsForNextSlot(ctx, agreement, due)
      ? [{ job: agreement.name, trigger: TRIGGER.schedule, force: false, holds: kind.queued }]
      : [];
  });
  const interval = intervalCandidates(spared, ctx, woke, wake !== undefined);
  const brainPending = jobOf(spared.book, BRAIN).pending;
  const brainFirst = [
    ...interval.filter(({ job }) => job === BRAIN),
    ...(brainPending && !woke && brainDue(ctx, jobOf(spared.book, BRAIN))
      ? [{ job: BRAIN, trigger: brainPending.trigger, force: true, holds: true }]
      : [])
  ];
  const droppedBrain = brainPending && !brainDue(ctx, jobOf(spared.book, BRAIN)) ? setJob(spared, BRAIN, withoutPending) : spared;
  const afterBrain = brainFirst.reduce((acc, candidate) => admit(acc, ctx, candidate), droppedBrain);
  const others = [...chained(afterBrain, ctx, scoutAsk !== undefined), ...interval.filter(({ job }) => job !== BRAIN)];
  // Run now first, waiting or not, then the queue in the order its jobs began to wait.
  const order = (candidate: Candidate): number => (candidate.trigger === TRIGGER.run ? 0 : 1);
  const waitedSince = (candidate: Candidate): string => jobOf(spared.book, candidate.job).pending?.at ?? ctx.at;
  const afterJobs = byJob([...triggered, ...others])
    .sort(
      (first, second) =>
        order(first) - order(second) ||
        waitedSince(first).localeCompare(waitedSince(second)) ||
        first.job.localeCompare(second.job)
    )
    .reduce((acc, candidate) => admit(acc, ctx, candidate), afterBrain);
  const wanted = (entry: InboxEntry): boolean =>
    entry === wake ||
    entry === scoutAsk ||
    running.some((agreement) => eventsFor([entry], agreement).length > 0);
  const unwanted = fresh.filter((entry) => !wanted(entry));
  const logged = unwanted.reduce(
    (acc, { event }) =>
      log(acc, `nobody wants event ${event.id} (${event.kind}${event.job ? ` for ${event.job}` : ''})`),
    afterJobs
  );
  const consumed = [...fresh, ...repeats];
  const finished: Acc = {
    ...logged,
    book: {
      ...logged.book,
      jobs: withoutGone(logged.book.jobs, input.defined),
      events: [...logged.book.events, ...fresh.map(({ event }) => event.id)].slice(-EVENTS_KEPT)
    },
    effects: consumed.length
      ? [...logged.effects, { kind: 'consume', files: consumed.map(({ file }) => file) }]
      : logged.effects
  };
  return {
    book: finished.book,
    starts: finished.starts,
    effects: finished.effects,
    answer: { runner: ctx.fromRunner, nextAt: nextAtOf(finished, ctx) }
  };
};

/** The book with a card's claim let go, after its post failed, so the next tick claims and posts it again. */
export const releaseClaim = (book: JobBook, job: string, runId: string): JobBook => {
  const state = jobOf(book, job);
  return state.run?.id === runId ? withJob(book, job, withoutRun(state, runId)) : book;
};

/**
 * A card job's end, once the tick has posted its card: recorded by its job's rules, after `effects` this tick already
 * has, whose alerts count toward the day's.
 */
export const cardEnded = (
  input: DecideInput,
  book: JobBook,
  job: string,
  runId: string,
  answer: string,
  effects: readonly Effect[] = []
): { book: JobBook; effects: readonly Effect[] } => {
  const ctx = ctxOf(input);
  const acc = recordEnded(
    { book, starts: [], effects, chain: [] },
    ctx,
    job,
    runId,
    ctx.at,
    answer,
    END_REASON.answer
  );
  return { book: acc.book, effects: acc.effects };
};
