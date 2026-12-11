import { KINDS, kindOf, type JobKind } from '@/responsibilities/kinds';
import { dayOf, EVENTS_KEPT, jobOf, withJob, type JobBook } from '@/responsibilities/ledger';
import {
  applyRunEnd,
  mayRun,
  OUTCOME,
  RUN_STATE,
  SKIP,
  TERM,
  termOf,
  type Outcome,
  type ResponsibilityState,
  type RunRecord,
  type Skip
} from '@/responsibilities/rules';
import { nextDue } from '@/responsibilities/schedule';
import { isRunnable, matchesOn, ON_HEARTBEAT, RESPONSIBILITY_STATUS, type Agreement } from '@/responsibilities/schema';
import { TICK_MAX_MS, TICK_STALE_MS } from './health';
import { triggerOf, type HeartbeatEvent, type InboxEntry, type TriggerEvent } from './inbox';

const MINUTE_MS = 60_000;
// How long a brain refresh that never finished, and failed its one retry, waits before the next try.
const REFRESH_RETRY_MS = 6 * 60 * MINUTE_MS;
const GAP_MS = TICK_STALE_MS;
const SETTLE_MS = 2 * MINUTE_MS;
const UNATTACHED_MS = 5 * MINUTE_MS;
const NEXT_MIN_MS = MINUTE_MS;
const NEXT_MAX_MS = TICK_MAX_MS;
export const BRAIN = 'brain';
const BRAIN_TIMEOUT_MINUTES = 45;
const SCOUT_TIMEOUT_MINUTES = 20;
export const HOME_DAILY_RUNS = 40;
const DAILY_ALERTS = 10;

/** The triggers the heartbeat raises itself, beside an event's own kind. */
const TRIGGER = {
  schedule: 'schedule',
  interval: 'interval',
  run: 'run',
  wake: 'wake',
  scout: 'scout'
} as const;

/** Why a run's agent ended: it answered, or the heartbeat found the run lost. */
export const END_REASON = { answer: 'answer', lost: 'lost' } as const;

export const LOST = {
  runner: 'error: the runner stopped mid-run',
  agent: 'error: its agent is gone; the run was lost',
  unattached: 'error: no agent took the run within 5 minutes',
  timedOut: 'error: timed out'
} as const;

/** The runner as `live/runner.json` records it: live while its beat is fresh. */
export interface RunnerSeen {
  readonly live: boolean;
  readonly token: string;
  readonly beatAt: string;
}

/** What the runner's tab saw since its last tick: its agents, the runs it attached, and the ones that ended. */
export interface Seen {
  readonly token: string;
  readonly agents: readonly string[];
  readonly attached?: readonly { readonly runId: string; readonly agentId: string }[];
  readonly ended?: readonly { readonly agentId: string; readonly reason: string; readonly answer: string }[];
  readonly worktrees?: readonly { readonly agentId: string; readonly path: string }[];
  /** The cmux workspaces open now, which a feeder's and the home lens's briefs list. */
  readonly workspaces?: readonly string[];
  /** Set on the runner's last tick before `/heartbeat off` releases it. */
  readonly off?: boolean;
}

export interface DecideInput {
  readonly book: JobBook;
  readonly agreements: readonly Agreement[];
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
  /** The worktrees still on disk, of those the runs named. */
  readonly existingPaths: ReadonlySet<string>;
  readonly lastTickAt: string | null;
  readonly everyMinutes: number;
  readonly now: Date;
  readonly timeZone: string;
}

/** A run to start: the tick builds its agent, brief and policy. */
export interface Start {
  readonly job: string;
  readonly trigger: string;
  readonly runId: string;
  readonly startedAt: string;
  readonly deadlineAt: string;
  readonly runner: string;
  /** The event that raised it, when one did, for its brief to quote. */
  readonly event?: TriggerEvent;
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
  | { readonly kind: 'brain-cards' }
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
  /** The jobs this tick already started, held or skipped: each is decided once. */
  readonly considered: readonly string[];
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
  readonly event?: TriggerEvent;
}

const ms = (iso: string | undefined | null): number => (iso ? Date.parse(iso) : NaN);

/** The calendar day of `date` in `timeZone`, as YYYY-MM-DD. */
export const dayIn = (date: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

/** Whether a tick that carries `seen` is the live runner's own. */
export const fromLiveRunner = (runner: RunnerSeen | null, seen: Seen | undefined): boolean =>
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
const scoutAnswer = (answer: string, reason: string): string => {
  if (/^(quiet|changed|waiting|needs-you|error)\s*:/i.test(closingLine(answer))) {
    return answer;
  }
  const line = closingLine(answer) || 'done';
  return reason === END_REASON.answer
    ? `${/^sent [1-9]/i.test(line) ? 'changed' : 'quiet'}: ${line}`
    : `error: the scout stopped (${reason})`;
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

// One run's end recorded: its outcome by its job's rules, its report and alert as effects, its worktrees kept, and the
// chain event it raises. An end whose run the book already recorded changes nothing.
const recordEnded = (
  acc: Acc,
  ctx: Ctx,
  name: string,
  runId: string,
  startedAt: string,
  answer: string,
  reason: string,
  worktrees: readonly string[] = []
): Acc => {
  const state = jobOf(acc.book, name);
  if (state.history.some((record) => record.runId === runId)) {
    return acc;
  }
  const seconds = Math.max(0, Math.round((ctx.nowMs - ms(startedAt)) / 1000));
  const agreement = ctx.byName.get(name);
  const kept = [...new Set([...(state.worktrees ?? []), ...worktrees])].filter((path) =>
    ctx.input.existingPaths.has(path)
  );
  const carried = {
    ...(state.seenStatus ? { seenStatus: state.seenStatus } : {}),
    ...(state.pending ? { pending: state.pending } : {}),
    ...(state.triedAt ? { triedAt: state.triedAt, retried: state.retried ?? false } : {}),
    ...(state.pilotSince && !agreement ? { pilotSince: state.pilotSince } : {}),
    ...(kept.length ? { worktrees: kept } : {})
  };
  const { run: _run, ...rest } = state;
  if (!agreement) {
    const ended = { ...builtInEnd(rest, answer, reason, { runId, at: ctx.at, seconds }), ...carried };
    const outcome = ended.lastOutcome ?? OUTCOME.error;
    const next = { ...acc, book: withJob(acc.book, name, ended), chain: [...acc.chain, `job:${name}:${outcome}`] };
    return name === BRAIN ? effect(effect(next, { kind: 'brain-cards' }), { kind: 'dashboard' }) : next;
  }
  const kind = kindOf(agreement);
  const said = kind.kind === KINDS.scout.kind ? scoutAnswer(answer, reason) : answer;
  const end = applyRunEnd(rest, agreement, { answer: said, at: ctx.at, day: ctx.day, seconds });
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
    worktrees: kept.length ? kept : undefined,
    history: end.state.history.map((record, index) => (index === 0 ? { runId, ...record } : record))
  };
  const outcome = ended.lastOutcome ?? OUTCOME.error;
  const alarming = ended.state === RUN_STATE.needsYou || ended.state === RUN_STATE.error;
  const alertsSoFar = acc.effects.filter((item) => item.kind === 'alert').length;
  const withEnd: Acc = {
    ...acc,
    book: withJob(acc.book, name, ended),
    chain: [...acc.chain, `job:${name}:${outcome}`]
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
  return kind.builtIn ? effect(alerted, { kind: 'dashboard' }) : alerted;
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
  const piloted =
    before !== undefined && before !== RESPONSIBILITY_STATUS.pilot && agreement.status === RESPONSIBILITY_STATUS.pilot
      ? { ...resumed, pilotSince: ctx.at }
      : resumed;
  return setJob(acc, agreement.name, () => ({ ...piloted, seenStatus: agreement.status }));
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
    .reduce((next, [name]) => setJob(next, name, ({ pending: _pending, ...state }) => state), acc);

const isScheduled = (agreement: Agreement): boolean => agreement.schedule !== '' && agreement.schedule !== ON_HEARTBEAT;

const dueAt = (ctx: Ctx, agreement: Agreement, state: ResponsibilityState): number => {
  const due = isScheduled(agreement) ? nextDue(agreement.schedule, state, ctx.input.now, ctx.input.timeZone) : null;
  return due ? due.getTime() : Infinity;
};

const lostLine = (
  ctx: Ctx,
  runner: string,
  agentId: string | undefined,
  startedAt: string,
  deadlineAt: string
): string | null => {
  const { runner: live, seen } = ctx.input;
  const ownRunner = live?.live === true && runner === live.token;
  // After a gap the runner may not have beaten yet, so only the clocks end a run on that tick.
  if (!ownRunner && !ctx.gap) {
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
    const attached = run && seen.attached?.find((item) => item.runId === run.id);
    const agentId = run?.agentId ?? attached?.agentId;
    const trees = agentId
      ? (seen.worktrees ?? []).filter((item) => item.agentId === agentId).map((item) => item.path)
      : [];
    if (!run || (!attached && trees.length === 0)) {
      return next;
    }
    const { prompt: _prompt, ...rest } = run;
    const linked = attached && !run.agentId ? { ...rest, agentId: attached.agentId } : run;
    const policy = { ...linked.policy, worktrees: [...new Set([...linked.policy.worktrees, ...trees])] };
    return setJob(next, name, (current) => ({ ...current, run: { ...linked, policy } }));
  }, acc);

const endSeen = (acc: Acc, ctx: Ctx, seen: Seen): Acc =>
  (seen.ended ?? []).reduce((next, ended) => {
    const found = Object.entries(next.book.jobs).find(([, state]) => state.run?.agentId === ended.agentId);
    const run = found?.[1].run;
    return found && run
      ? recordEnded(next, ctx, found[0], run.id, run.startedAt, ended.answer, ended.reason, run.policy.worktrees)
      : next;
  }, acc);

const endLost = (acc: Acc, ctx: Ctx): Acc =>
  Object.entries(acc.book.jobs).reduce((next, [name, state]) => {
    const run = state.run;
    const line = run ? lostLine(ctx, run.runner, run.agentId, run.startedAt, run.deadlineAt) : null;
    return run && line
      ? log(
          recordEnded(next, ctx, name, run.id, run.startedAt, line, END_REASON.lost, run.policy.worktrees),
          `${name}: ${line}`
        )
      : next;
  }, acc);

const brainMayTry = (ctx: Ctx, state: ResponsibilityState): boolean => {
  const unfinished = ms(state.triedAt) > (ms(ctx.input.refresh.refreshedAt) || 0);
  return !unfinished || !state.retried || !insideRetryWindow(ms(state.triedAt), ctx.nowMs);
};

const brainDue = (ctx: Ctx, state: ResponsibilityState): boolean =>
  ctx.input.refresh.why !== '' && !ctx.input.syncRunning && brainMayTry(ctx, state);

// A trigger the operator or a chain raised bypasses the tasks gate and its cap; a clock's doesn't.
const forceOf = (trigger: string): boolean => trigger !== TRIGGER.schedule && trigger !== TRIGGER.interval;

// The slot keeps the first catch-up; a bare one gives way to one that carries an event, so its data isn't lost.
const hold = (acc: Acc, ctx: Ctx, candidate: Candidate): Acc =>
  candidate.holds
    ? setJob(acc, candidate.job, (state) =>
        state.pending && (state.pending.event || !candidate.event)
          ? state
          : {
              ...state,
              pending: {
                trigger: candidate.trigger,
                at: state.pending?.at ?? ctx.at,
                ...(candidate.event ? { event: candidate.event } : {})
              }
            }
      )
    : acc;

const capWhy = (skip: Skip): string => `${skip} reached`;

const CAP_WHYS: ReadonlySet<string> = new Set(Object.values(SKIP).map(capWhy));

const skippedToday = (ctx: Ctx, state: ResponsibilityState): boolean =>
  state.skipped !== undefined && dayIn(new Date(state.skipped.at), ctx.input.timeZone) === ctx.day;

const cappedToday = (ctx: Ctx, state: ResponsibilityState): boolean =>
  skippedToday(ctx, state) && CAP_WHYS.has(state.skipped?.why ?? '');

// The same skip already recorded today changes nothing, so a job held by its cap leaves the book alone each tick.
const skip = (acc: Acc, ctx: Ctx, name: string, why: string): Acc => {
  const state = jobOf(acc.book, name);
  if (state.pending === undefined && state.skipped?.why === why && skippedToday(ctx, state)) {
    return acc;
  }
  return log(
    setJob(acc, name, ({ pending: _pending, ...rest }) => ({
      ...rest,
      lastLine: `skipped: ${why}`,
      skipped: { at: ctx.at, why }
    })),
    `${name}: skipped, ${why}`
  );
};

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
        trigger: candidate.trigger,
        runId,
        startedAt: ctx.at,
        deadlineAt: new Date(ctx.nowMs + timeoutOf(ctx, job) * MINUTE_MS).toISOString(),
        runner: token,
        ...(candidate.event ? { event: candidate.event } : {})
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
  const prior = jobOf(counted.book, job);
  const brainTry =
    job === BRAIN
      ? {
          triedAt: ctx.at,
          retried:
            ms(prior.triedAt) > (ms(ctx.input.refresh.refreshedAt) || 0) &&
            insideRetryWindow(ms(prior.triedAt), ctx.nowMs)
        }
      : {};
  return setJob(counted, job, ({ pending: _pending, ...state }) => ({ ...state, ...brainTry }));
};

// Admission: one live run per job, agreement jobs one at a time, only the scout beside the brain, the caps, the tasks
// gate, and model work only in the live runner's own tick. A card job needs no model, so neither settling nor the brain
// holds it. What can't start yet keeps its one slot.
const admit = (before: Acc, ctx: Ctx, candidate: Candidate): Acc => {
  const { job } = candidate;
  if (before.considered.includes(job)) {
    return before;
  }
  const acc: Acc = { ...before, considered: [...before.considered, job] };
  const agreement = ctx.byName.get(job);
  const kind = kindOfJob(ctx, job);
  const readsTasks = kind.kind === KINDS.tasks.kind;
  const state = jobOf(acc.book, job);
  const { runner, seen } = ctx.input;
  const settling = acc.book.settleUntil !== undefined && ms(acc.book.settleUntil) > ctx.nowMs;
  const besideBrain = kind.kind === KINDS.scout.kind || kind.kind === KINDS.brain.kind;
  const waitsForModel = !kind.postsCard && (settling || (isLive(acc, BRAIN) && !besideBrain));
  const queuedBusy = [...ctx.byName.values()].some(
    (other) => other.name !== job && kindOf(other).queued && isLive(acc, other.name)
  );
  if (waitsForModel || isLive(acc, job) || (kind.queued && queuedBusy)) {
    return hold(acc, ctx, candidate);
  }
  if (agreement && (kind.queued || kind.postsCard || (readsTasks && !candidate.force))) {
    const capped = mayRun(
      agreement,
      state,
      kind.queued ? dayOf(acc.book, ctx.day).runs : 0,
      kind.queued ? HOME_DAILY_RUNS : Infinity,
      ctx.day
    );
    if (!capped.ok) {
      return skip(acc, ctx, job, capWhy(capped.skip));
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
    return setJob(effect(acc, { kind: 'card', job, runId: runIdOf(ctx, job) }), job, ({ pending: _pending, ...rest }) => rest);
  }
  if (!ctx.fromRunner || !runner || seen?.off === true) {
    return hold(acc, ctx, candidate);
  }
  return start(acc, ctx, candidate, runner.token);
};

// A Run now with no data says nothing its trigger doesn't; any other event is quoted in the brief.
const quoted = (event: HeartbeatEvent): { event?: TriggerEvent } =>
  event.kind === TRIGGER.run && !event.data ? {} : { event: triggerOf(event) };

const directed = (events: readonly InboxEntry[], name: string): InboxEntry | undefined =>
  events.find(({ event }) => event.job === name && event.kind === TRIGGER.run) ??
  events.find(({ event }) => event.job === name);

const listens = (events: readonly InboxEntry[], agreement: Agreement): InboxEntry | undefined =>
  agreement.on.length
    ? events.find(({ event }) => event.job === undefined && matchesOn(agreement.on, event.kind))
    : undefined;

// The interval jobs: on a wake, or each interval while the home is in use, the brain when its reasons hold, else tasks.
const intervalCandidates = (acc: Acc, ctx: Ctx, woke: boolean, forced: boolean): Candidate[] => {
  if (!woke || isLive(acc, BRAIN)) {
    return [];
  }
  const trigger = forced ? TRIGGER.wake : TRIGGER.interval;
  const tasks = inTermOf(ctx, KINDS.tasks.kind);
  if (brainDue(ctx, jobOf(acc.book, BRAIN))) {
    return [{ job: BRAIN, trigger, force: forced, holds: true }];
  }
  return tasks ? [{ job: tasks.name, trigger, force: forced, holds: true }] : [];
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
  return new Date(Math.min(Math.max(soonest, ctx.nowMs + NEXT_MIN_MS), ctx.nowMs + NEXT_MAX_MS)).toISOString();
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
  // A deliberate off holds until a runner ticks again; a cron tick leaves it be.
  const offAt = ctx.fromRunner ? (seen?.off === true ? ctx.at : undefined) : book.offAt;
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
    chain: [],
    considered: []
  };
  const statuses = input.agreements.reduce(
    (acc, agreement) => applyTerm(noticeStatus(acc, ctx, agreement), ctx, agreement),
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
  const ended = endLost(seen && ctx.fromRunner ? endSeen(attach(armed, seen), ctx, seen) : armed, ctx);
  const running = input.agreements.filter((agreement) => inTerm(agreement, ctx.day));
  const wake = fresh.find(({ event }) => event.job === undefined && event.kind === TRIGGER.wake);
  const scoutAsk = fresh.find(({ event }) => event.job === undefined && event.kind === TRIGGER.scout);
  const intervalDue = !ended.book.wokeAt || ctx.nowMs - ms(ended.book.wokeAt) >= input.everyMinutes * MINUTE_MS;
  const settling = ended.book.settleUntil !== undefined;
  // A wake while settling still comes due: admission holds it in the slot until settling ends.
  const woke = wake !== undefined || (ctx.around && intervalDue && !settling);
  const awake: Acc = woke ? { ...ended, book: { ...ended.book, wokeAt: ctx.at } } : ended;
  const triggered = running.flatMap((agreement): { candidate: Candidate; entry?: InboxEntry }[] => {
    const state = jobOf(awake.book, agreement.name);
    const entry = directed(fresh, agreement.name) ?? listens(fresh, agreement);
    if (entry) {
      return [
        {
          candidate: {
            job: agreement.name,
            trigger: entry.event.kind,
            force: true,
            holds: true,
            ...quoted(entry.event)
          },
          entry
        }
      ];
    }
    if (state.pending) {
      return [
        {
          candidate: {
            job: agreement.name,
            trigger: state.pending.trigger,
            force: forceOf(state.pending.trigger),
            holds: true,
            ...(state.pending.event ? { event: state.pending.event } : {})
          }
        }
      ];
    }
    const kind = kindOf(agreement);
    return (kind.queued || kind.postsCard) && dueAt(ctx, agreement, state) <= ctx.nowMs
      ? [{ candidate: { job: agreement.name, trigger: TRIGGER.schedule, force: false, holds: kind.queued } }]
      : [];
  });
  const brainPending = jobOf(awake.book, BRAIN).pending;
  const brainFirst = [
    ...intervalCandidates(awake, ctx, woke, wake !== undefined),
    ...(brainPending && !woke && brainDue(ctx, jobOf(awake.book, BRAIN))
      ? [{ job: BRAIN, trigger: brainPending.trigger, force: true, holds: true }]
      : [])
  ];
  const droppedBrain =
    brainPending && !brainDue(ctx, jobOf(awake.book, BRAIN))
      ? setJob(awake, BRAIN, ({ pending: _pending, ...state }) => state)
      : awake;
  const afterBrain = brainFirst.reduce((acc, candidate) => admit(acc, ctx, candidate), droppedBrain);
  const afterChain = chained(afterBrain, ctx, scoutAsk !== undefined).reduce(
    (acc, candidate) => admit(acc, ctx, candidate),
    afterBrain
  );
  const order = (item: { candidate: Candidate; entry?: InboxEntry }): number =>
    item.entry?.event.kind === TRIGGER.run ? 0 : 1;
  const afterJobs = [...triggered]
    .sort((first, second) => order(first) - order(second) || first.candidate.job.localeCompare(second.candidate.job))
    .reduce((acc, { candidate }) => admit(acc, ctx, candidate), afterChain);
  const wanted = (entry: InboxEntry): boolean =>
    entry === wake ||
    entry === scoutAsk ||
    running.some((agreement) =>
      entry.event.job === undefined ? listens([entry], agreement) !== undefined : entry.event.job === agreement.name
    );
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
    { book, starts: [], effects, chain: [], considered: [] },
    ctx,
    job,
    runId,
    ctx.at,
    answer,
    END_REASON.answer
  );
  return { book: acc.book, effects: acc.effects };
};
