import { KINDS, kindOf, type JobKind } from '@/responsibilities/kinds';
import { dayOf, EVENTS_KEPT, jobOf, withJob, type JobBook } from '@/responsibilities/ledger';
import {
  applyRunEnd,
  HISTORY_KEPT,
  mayRun,
  NO_POLICY,
  OUTCOME,
  PENDING_EVENTS_KEPT,
  readOutcome,
  type Ending,
  RUN_STATE,
  SKIP,
  TERM,
  termOf,
  type Cause,
  type Outcome,
  type ResponsibilityState,
  type Run,
  type RunRecord,
  type Skip
} from '@/responsibilities/rules';
import { isTooLate, nextDue } from '@/responsibilities/schedule';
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
/** How many notifications of new cards a home sends a day; a briefing, a failure or a question is never held back. */
export const DAILY_ALERTS = 10;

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
  card: 'the tick that claimed it was cut off; due again',
  redefined: 'error: its job changed before the run started'
} as const;

const OFF_LINE = 'error: the heartbeat was turned off';

// The ends that are no fault of the job: the heartbeat turned off, or its runner gone, mid-run. Read from why the run
// ended, never from its text, so no agent's answer can pass for one. The last try's lost runner is reported.
const isInterruption = (run: Run | undefined, reason: string, line: string): boolean =>
  reason === END_REASON.off ||
  (reason === END_REASON.lost && (line === LOST.redefined || (line === LOST.runner && !run?.lastTry)));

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
  /** Set when far more than a minute passed since the runner's last pulse: the machine slept in between. */
  readonly slept?: boolean;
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
  /** The tick comes from something that will never run a model, so work that needs one is passed over, not kept. */
  readonly checks?: boolean;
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
export interface Start extends Cause {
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
      readonly title: string;
      readonly body: string;
      /** Whether it counts toward `DAILY_ALERTS`, and so could have been held back by it. */
      readonly isCapped: boolean;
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
  /** Only checks run here: the tick asked for that, and no live runner is there to take model work. */
  readonly checksOnly: boolean;
  /** The machine slept, by the runner's own pulse, or the last tick was so long ago that nothing ticked. */
  readonly gap: boolean;
  /** Another session in the home was active within the interval. */
  readonly around: boolean;
}

interface Candidate extends Cause {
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
    checksOnly: input.checks === true && input.runner?.live !== true,
    gap: input.seen?.slept === true || input.lastTickAt === null || nowMs - ms(input.lastTickAt) > GAP_MS,
    around: input.lastUseAt !== null && nowMs - ms(input.lastUseAt) < input.everyMinutes * MINUTE_MS
  };
};

/** What is true of any of `sources`, so merging two causes loses neither's. */
export const causeOf = (...sources: readonly (Cause | undefined)[]): Cause => ({
  ...(sources.some((source) => source?.lastTry) ? { lastTry: true } : {}),
  ...(sources.some((source) => source?.followUp) ? { followUp: true } : {})
});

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

// The scout reports what it sent, not a quiet/changed line. Its outcome is read from that line, wherever it stands, since
// it may go on to say what it left out.
const scoutAnswer = (answer: string): string => {
  const sent = /^[*_`\s]*(sent [1-9].*)$/im.exec(answer)?.[1];
  if (sent) {
    return `changed: ${sent}`;
  }
  const line = closingLine(answer) || 'done';
  return /^(quiet|changed|waiting|needs-you|error)\s*:/i.test(line) ? answer : `quiet: ${line}`;
};

// The brain's own end, which gives no outcome word when all went well.
const brainOutcome = (answer: string, reason: string): Ending => {
  const text = closingLine(answer) || 'done';
  const failed = reason !== END_REASON.answer || /^error\s*:/i.test(text);
  return { text, outcome: failed ? OUTCOME.error : /^quiet\s*:/i.test(text) ? OUTCOME.quiet : OUTCOME.changed };
};

// A run with no agreement to judge it by: the brain's, or one whose job file went or broke while it ran.
const endWithoutAgreement = (state: ResponsibilityState, { outcome, text }: Ending, record: Omit<RunRecord, 'outcome' | 'line'>): ResponsibilityState => ({
  ...state,
  state: outcome === OUTCOME.error ? RUN_STATE.error : outcome === OUTCOME.needsYou ? RUN_STATE.needsYou : RUN_STATE.idle,
  lastRunAt: record.at,
  lastOutcome: outcome,
  lastLine: text,
  history: [{ ...record, outcome, line: text }, ...state.history].slice(0, HISTORY_KEPT)
});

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
    ...(state.pilotSince ? { pilotSince: state.pilotSince } : {})
  };
  // A run another job's end started raises none of its own, however it ended, so jobs that listen to each other can't go
  // round. The end of a home's own copy is the end of the shipped job it replaces too, so what follows that one follows it.
  const names = [name, ...(agreement?.replaces ? [agreement.replaces] : [])];
  const chainAfter = (outcome: Outcome): readonly string[] =>
    held.run?.followUp ? acc.chain : [...acc.chain, ...names.map((job) => `job:${job}:${outcome}`)];
  // An interrupted run leaves the job as it was, says so, and runs again on its schedule: no card, alert or report, and
  // it never counts toward the job's runs today. A run that gets another try ends the same way, its retry in the slot
  // with whatever already waited there.
  const retries = !ctx.checksOnly && mayRetry(agreement, held.run, reason, answer);
  if (retries || isInterruption(held.run, reason, answer)) {
    const line = readOutcome(endedAnswer(answer, reason)).text;
    const ended: ResponsibilityState = {
      ...state,
      ...carried,
      lastRunAt: ctx.at,
      lastOutcome: OUTCOME.interrupted,
      lastLine: `interrupted: ${line}${retries ? '; trying once more' : ''}`,
      history: [{ runId, at: ctx.at, seconds, outcome: OUTCOME.interrupted, line }, ...state.history].slice(0, HISTORY_KEPT)
    };
    const next: Acc = { ...acc, book: withJob(acc.book, name, ended), chain: chainAfter(OUTCOME.interrupted) };
    return retries ? hold(next, ctx, { job: name, trigger: TRIGGER.retry, force: false, holds: true, lastTry: true }) : next;
  }
  if (!agreement) {
    const said = endedAnswer(answer, reason);
    const ending = name === BRAIN ? brainOutcome(answer, reason) : readOutcome(said);
    const ended = { ...endWithoutAgreement(state, ending, { runId, at: ctx.at, seconds }), ...carried };
    const next = { ...acc, book: withJob(acc.book, name, ended), chain: chainAfter(ending.outcome) };
    if (name === BRAIN) {
      return effect(effect(next, { kind: 'brain-cards' }), { kind: 'dashboard' });
    }
    return ended.state === RUN_STATE.idle ? next : effect(next, { kind: 'result', job: name, runId, title: name, line: ending.text, answer: said });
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
  // A check runs as often as every 15 minutes, so only the first of its failures in a row skips the cap.
  const isCapped = kind.postsCard && !(alarming && ended.state !== state.state);
  const cappedSoFar = acc.effects.filter((item) => item.kind === 'alert' && item.isCapped).length;
  const withEnd: Acc = {
    ...acc,
    book: withJob(acc.book, name, ended),
    effects: end.endsJob ? [...acc.effects, { kind: 'status', job: name, status: end.endsJob }] : acc.effects,
    chain: chainAfter(outcome)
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
    end.notify && (!isCapped || dayOf(acc.book, ctx.day).notifications + cappedSoFar < DAILY_ALERTS)
      ? effect(reported, { kind: 'alert', job: name, title: agreement.title, body: end.line, isCapped })
      : reported;
  // A run that speaks leaves a card in the inbox, uncapped, unless its job's whole work is posting a card.
  const resulted =
    end.notify && !kind.postsCard
      ? effect(alerted, { kind: 'result', job: name, runId, title: agreement.title, line: end.line, answer: said })
      : alerted;
  return kind.builtIn ? effect(resulted, { kind: 'dashboard' }) : resulted;
};

// An operator's status change, noticed against the status the last tick saw: back from paused answers the pause's
// question; a pilot's start is dated, so its next run reaches the operator and its review counts from then. A pilot from
// before that date was kept counts from now.
const noticeStatus = (acc: Acc, ctx: Ctx, agreement: Agreement): Acc => {
  const state = jobOf(acc.book, agreement.name);
  const before = state.seenStatus;
  const isPilot = agreement.status === RESPONSIBILITY_STATUS.pilot;
  if (before === agreement.status && (!isPilot || state.pilotSince)) {
    return acc;
  }
  const { needs, lastLine, ...rest } = state;
  const resumed =
    before === RESPONSIBILITY_STATUS.paused && isRunnable(agreement) && needs !== undefined
      ? { ...rest, state: RUN_STATE.idle, ...(lastLine !== undefined && lastLine !== needs ? { lastLine } : {}) }
      : state;
  const piloted = isPilot ? { ...resumed, pilotSince: ctx.at } : resumed;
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

// A time its schedule missed that waited until it was too late to run.
const waitedTooLong = (ctx: Ctx, { schedule, catchUpMinutes }: Agreement, { pending }: ResponsibilityState): boolean =>
  pending?.trigger === TRIGGER.schedule &&
  pending.force !== true &&
  !pending.events?.length &&
  isTooLate(schedule, catchUpMinutes, ctx.input.now, ctx.input.timeZone);

// A job that no longer runs (paused, retired, out of term, or its file gone) drops what waited for it.
const dropStalePending = (acc: Acc, ctx: Ctx): Acc =>
  Object.entries(acc.book.jobs)
    .filter(([name, state]) => {
      const agreement = ctx.byName.get(name);
      return (
        name !== BRAIN &&
        state.pending !== undefined &&
        !(agreement && inTerm(agreement, ctx.day) && !waitedTooLong(ctx, agreement, state))
      );
    })
    .reduce((next, [name]) => setJob(next, name, withoutPending), acc);

// The jobs a file defines, the brain (which has none), and any other only while a run of it is live.
const withoutGone = (jobs: JobBook['jobs'], defined: readonly string[]): JobBook['jobs'] => {
  const named = new Set([...defined, BRAIN]);
  return Object.fromEntries(Object.entries(jobs).filter(([name, state]) => named.has(name) || state.run !== undefined));
};

const isScheduled = (agreement: Agreement): boolean => agreement.schedule !== '' && agreement.schedule !== ON_HEARTBEAT;

const dueAt = (ctx: Ctx, agreement: Agreement, state: ResponsibilityState): number => {
  const { schedule, catchUpMinutes } = agreement;
  const due = isScheduled(agreement) ? nextDue(schedule, { ...state, catchUpMinutes }, ctx.input.now, ctx.input.timeZone) : null;
  return due ? due.getTime() : Infinity;
};

/** Whether the book a decision made is settling: `decide` drops a `settleUntil` that has passed. */
export const isSettling = ({ settleUntil }: JobBook): boolean => settleUntil !== undefined;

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
    const line = run ? lostLine(ctx, isSettling(acc.book), run) : null;
    if (!run || !line) {
      return next;
    }
    // A tick can be stopped with its card already out, so the claim just goes and the job is due again: a card that is
    // there is never posted twice.
    const ended =
      line === LOST.card
        ? { ...next, book: releaseClaim(next.book, name, run.id) }
        : recordEnded(next, ctx, name, run.id, run.startedAt, line, END_REASON.lost);
    return log(ended, `${name}: ${line}`);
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
          ...causeOf(candidate, state.pending),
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
        ...causeOf(candidate),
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
    ...causeOf(candidate),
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

// A turn let go for good: nothing here will ever run it, and a runner that comes later starts from its next one.
const passOver = (acc: Acc, ctx: Ctx, name: string): Acc =>
  log(setJob(acc, name, (state) => ({ ...withoutPending(state), passedAt: ctx.at })), `${name}: passed over, only checks run here`);

// Admission: one live run per job, agreement jobs one at a time, only the scout beside the brain, the caps, the tasks
// gate, and model work only in the live runner's own tick. Nothing starts while settling, a card's check included, since a
// Mac that wakes for seconds would cut it off; the brain holds model work alone. What can't start yet keeps its one slot,
// unless only checks run here.
const admit = (acc: Acc, ctx: Ctx, candidate: Candidate): Acc => {
  const { job } = candidate;
  const agreement = ctx.byName.get(job);
  const kind = kindOfJob(ctx, job);
  const settling = isSettling(acc.book);
  // Just after a sleep a runner may be there and not have beaten yet, so nothing is let go for good until that settles.
  if (ctx.checksOnly && !kind.postsCard && !settling) {
    return passOver(acc, ctx, job);
  }
  const readsTasks = kind.kind === KINDS.tasks.kind;
  const state = jobOf(acc.book, job);
  const { runner, seen } = ctx.input;
  const besideBrain = kind.kind === KINDS.scout.kind || kind.kind === KINDS.brain.kind;
  const waitsForBrain = !kind.postsCard && isLive(acc, BRAIN) && !besideBrain;
  if (settling || waitsForBrain || isLive(acc, job) || (kind.queued && queueHeld(acc, job))) {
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
      // A clock comes round again and the operator can press Run now again; nothing else here would.
      const isOwed = candidate.lastTry || candidate.followUp || candidate.events?.length;
      return isOwed ? recordSkip(hold(acc, ctx, candidate), ctx, job, why) : skip(acc, ctx, job, why);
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
    ...causeOf(pending),
    ...eventsOf({ events, dropped: (pending?.dropped ?? 0) + all.length - events.length })
  };
};

const ofKind = (running: readonly Agreement[], kind: JobKind['kind']): Agreement | undefined =>
  running.find((agreement) => kindOf(agreement).kind === kind);

// The interval jobs: on a wake, or each interval while the home is in use, the brain when its reasons hold, else tasks.
// The interval's clock, like a schedule's, never raises a job already running; a wake does, and waits in its slot.
const intervalCandidates = (acc: Acc, ctx: Ctx, running: readonly Agreement[], woke: boolean, forced: boolean): Candidate[] => {
  if (!woke || isLive(acc, BRAIN)) {
    return [];
  }
  const trigger = forced ? TRIGGER.wake : TRIGGER.interval;
  const tasks = ofKind(running, KINDS.tasks.kind);
  if (brainDue(ctx, jobOf(acc.book, BRAIN))) {
    return [{ job: BRAIN, trigger, force: forced, holds: true }];
  }
  return tasks && (forced || !isLive(acc, tasks.name)) ? [{ job: tasks.name, trigger, force: forced, holds: true }] : [];
};

const chained = (acc: Acc, ctx: Ctx, running: readonly Agreement[], scoutAsked: boolean): Candidate[] => {
  const raised = acc.chain;
  const scout = ofKind(running, KINDS.scout.kind);
  const tasks = ofKind(running, KINDS.tasks.kind);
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
    ...causeOf(one, two),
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
      ...(ctx.gap ? [{ kind: 'log', line: 'woke after a gap; nothing starts for 2 minutes' } as const] : [])
    ],
    chain: []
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
      statuses
    );
  const seenEnded = seen && ctx.fromRunner ? endSeen(attach(armed, seen), ctx, seen) : armed;
  // A run that ends here can leave its work waiting again, so what is off is dropped after.
  const ended = dropStalePending(
    endLost(seen?.off === true && ctx.fromRunner ? endOff(seenEnded, ctx, seen) : seenEnded, ctx),
    ctx
  );
  // A job this tick just ended or paused is over, whatever its file said when the tick began.
  const over = new Set(ended.effects.flatMap((item) => (item.kind === 'status' ? [item.job] : [])));
  const running = input.agreements.filter((agreement) => inTerm(agreement, ctx.day) && !over.has(agreement.name));
  const wake = fresh.find(({ event }) => event.job === undefined && event.kind === TRIGGER.wake);
  const scoutAsk = fresh.find(({ event }) => event.job === undefined && event.kind === TRIGGER.scout);
  const intervalDue = !ended.book.wokeAt || ctx.nowMs - ms(ended.book.wokeAt) >= input.everyMinutes * MINUTE_MS;
  const settling = isSettling(ended.book);
  // A wake while settling still comes due: admission holds it in the slot until settling ends.
  const woke = wake !== undefined || (ctx.around && intervalDue && !settling);
  const awake: Acc = woke ? effect({ ...ended, book: { ...ended.book, wokeAt: ctx.at } }, { kind: 'sweep-cards' }) : ended;
  // Another job's end, `job:<name>:changed`, starts a job whose `on:` names it.
  const endings = running.flatMap((agreement): Candidate[] => {
    const trigger = awake.chain.find((kind) => matchesOn(agreement.on, kind));
    return trigger ? [{ job: agreement.name, trigger, force: false, holds: true, followUp: true }] : [];
  });
  // A schedule's clock raises only a job with no live run: one still running would otherwise queue the slot it runs.
  const triggered = running.flatMap((agreement): Candidate[] => {
    const state = jobOf(awake.book, agreement.name);
    const candidate = triggeredBy(state, agreement, eventsFor(fresh, agreement));
    if (candidate) {
      return [candidate];
    }
    const kind = kindOf(agreement);
    return (kind.queued || kind.postsCard) && state.run === undefined && dueAt(ctx, agreement, state) <= ctx.nowMs
      ? [{ job: agreement.name, trigger: TRIGGER.schedule, force: false, holds: kind.queued }]
      : [];
  });
  const interval = intervalCandidates(awake, ctx, running, woke, wake !== undefined);
  const brainPending = jobOf(awake.book, BRAIN).pending;
  const brainFirst = [
    ...interval.filter(({ job }) => job === BRAIN),
    ...(brainPending && !woke && brainDue(ctx, jobOf(awake.book, BRAIN))
      ? [{ job: BRAIN, trigger: brainPending.trigger, force: true, holds: true }]
      : [])
  ];
  const droppedBrain = brainPending && !brainDue(ctx, jobOf(awake.book, BRAIN)) ? setJob(awake, BRAIN, withoutPending) : awake;
  const afterBrain = brainFirst.reduce((acc, candidate) => admit(acc, ctx, candidate), droppedBrain);
  const others = [...chained(afterBrain, ctx, running, scoutAsk !== undefined), ...interval.filter(({ job }) => job !== BRAIN)];
  // Run now first, waiting or not, then the queue in the order its jobs began to wait.
  const order = (candidate: Candidate): number => (candidate.trigger === TRIGGER.run ? 0 : 1);
  const waitedSince = (candidate: Candidate): string => jobOf(awake.book, candidate.job).pending?.at ?? ctx.at;
  const afterJobs = byJob([...triggered, ...endings, ...others])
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

/**
 * The book with a card's claim let go, after its post failed or was cut off, and what it was for back in the job's slot, so
 * a tick claims and posts it again even when its schedule wouldn't: a Run now, or an event already taken in.
 */
export const releaseClaim = (book: JobBook, job: string, runId: string): JobBook => {
  const { run, ...state } = jobOf(book, job);
  return run?.id === runId
    ? withJob(book, job, { ...state, pending: state.pending ?? { trigger: run.trigger, at: run.startedAt, force: true, ...causeOf(run) } })
    : book;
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
