import { FILES } from '@/config';
import { isTriggerEvent } from '@/heartbeat/inbox';
import { KINDS } from '@/responsibilities/kinds';
import { EMPTY_STATE, RUN_STATE, SHELL, type Pending, type Policy, type ResponsibilityState, type Run } from '@/responsibilities/rules';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { isRecord } from '@/shared/json-block';
import { log } from '@/shared/log';
import { readJsonData, withLease, type JsonUpdate } from '@/shared/update-json';
import { writeJsonAtomic } from '@/shared/utils';

export interface DayCounts {
  readonly day: string;
  readonly runs: number;
  readonly notifications: number;
}

/**
 * The job book: every job's runtime state, the home's counts for the day, the ids of the last inbox events taken, and the
 * heartbeat's clocks. Read and changed whole, though it lives in two files: what should survive a restore in
 * `ledger/jobs.json` (tracked in the home's history), and what matters only while something runs in `live/heartbeat/runs.json`.
 * Changed only through `updateBook`, under one lock, so no reader sees half of an update.
 */
export interface JobBook {
  readonly day: DayCounts;
  readonly jobs: Readonly<Record<string, ResponsibilityState>>;
  readonly events: readonly string[];
  /** Until when no model work starts and no run is ended as its runner's, after a gap in the ticks; card jobs still post. */
  readonly settleUntil?: string;
  /** When the interval jobs last came due, while the home was in use. */
  readonly wokeAt?: string;
  /** Set by the runner's last tick before it was turned off on purpose; the next tick, from anything, clears it. */
  readonly offAt?: string;
  /** Moves on by one with every locked change, so a runner can tell a book it hasn't answered from one it has. */
  readonly revision: number;
}

/** Where the book's two halves live. */
export interface BookFiles {
  readonly jobs: string;
  readonly runs: string;
}

export const EVENTS_KEPT = 500;

export const EMPTY_BOOK: JobBook = { day: { day: '', runs: 0, notifications: 0 }, jobs: {}, events: [], revision: 0 };

const bookFiles = (): BookFiles => ({ jobs: FILES.JOBS, runs: FILES.RUNS });

const isRunState = (value: unknown): value is ResponsibilityState['state'] =>
  Object.values(RUN_STATE).some((state) => state === value);

/** Whether a value holds the fields every reader of a job's state relies on. */
export const isJobState = (value: unknown): value is ResponsibilityState =>
  isRecord(value) && isRunState(value.state) && typeof value.runsToday === 'number' && Array.isArray(value.history);

const isString = (value: unknown): value is string => typeof value === 'string';
// A stored time a tick compares with the clock; a string that isn't one would stop the tick, so it never reads.
const isTime = (value: unknown): value is string => isString(value) && Number.isFinite(Date.parse(value));

const isStrings = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every(isString);

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

const isPolicy = (value: unknown): value is Policy =>
  isRecord(value) &&
  [value.tools, value.commands, value.writes, value.grants, value.worktrees].every(isStrings) &&
  Object.values(SHELL).some((shell) => shell === value.shell) &&
  isBoolean(value.answersDialogs) &&
  [value.borrowed, value.privateNames].every((list) => list === undefined || isStrings(list)) &&
  (value.proposesAs === undefined || isString(value.proposesAs));

const isAgentDef = (value: unknown): boolean =>
  isRecord(value) && [value.name, value.description, value.prompt].every(isString) && isStrings(value.tools);

const isRun = (value: unknown): value is Run =>
  isRecord(value) &&
  [value.id, value.job, value.trigger, value.runner].every(isString) &&
  [value.startedAt, value.deadlineAt].every(isTime) &&
  Object.values(KINDS).some((row) => row.kind === value.kind) &&
  (value.agentId === undefined || isString(value.agentId)) &&
  (value.prompt === undefined || isString(value.prompt)) &&
  isRecord(value.agent) &&
  isString(value.agent.type) &&
  (value.agent.register === undefined || isAgentDef(value.agent.register)) &&
  isPolicy(value.policy);

const isPending = (value: unknown): value is Pending =>
  isRecord(value) &&
  isString(value.trigger) &&
  (value.force === undefined || value.force === true) &&
  isTime(value.at) &&
  (value.events === undefined || (Array.isArray(value.events) && value.events.every(isTriggerEvent))) &&
  (value.dropped === undefined || (Number.isInteger(value.dropped) && Number(value.dropped) >= 0));

// A job's fields that matter only while something runs, each with the check a read from disk passes: its run (prompt,
// policy, worktrees), what waits to run, and the brain's refresh retry, which a restore may forget at one extra try's cost.
const LIVE_FIELDS = { run: isRun, pending: isPending, triedAt: isTime, retried: isBoolean } as const;
type LiveField = keyof typeof LIVE_FIELDS;
type LiveJob = Pick<ResponsibilityState, LiveField>;
type DurableJob = Omit<ResponsibilityState, LiveField>;

const isLiveField = (key: string): key is LiveField => Object.hasOwn(LIVE_FIELDS, key);

// Object.fromEntries forgets its keys; what is left of a job's state without its live fields is its durable half.
const durableOf = (state: ResponsibilityState): DurableJob =>
  Object.fromEntries(Object.entries(state).filter(([key]) => !isLiveField(key))) as DurableJob;

const liveFrom = (value: unknown, dropped: (field: string) => void = () => undefined): LiveJob =>
  isRecord(value)
    ? Object.entries(LIVE_FIELDS).reduce<LiveJob>((live, [key, valid]) => {
        if (valid(value[key])) {
          return { ...live, [key]: value[key] };
        }
        if (value[key] !== undefined) {
          dropped(key);
        }
        return live;
      }, {})
    : {};

const liveOf = (state: ResponsibilityState): LiveJob => liveFrom(state);

const ledgerLog = log.with('ledger');

// The heartbeat's clocks, kept in the live half beside the runs.
const CLOCKS = ['settleUntil', 'wokeAt', 'offAt'] as const;
type Clocks = Pick<JobBook, (typeof CLOCKS)[number]>;

const clocksOf = (source: Partial<Record<keyof Clocks, unknown>>): Clocks =>
  CLOCKS.reduce<Clocks>((clocks, key) => {
    const value = source[key];
    return isTime(value) ? { ...clocks, [key]: value } : clocks;
  }, {});

const named = <T>(value: unknown, pick: (entry: unknown, name: string) => T | null): Record<string, T> =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).flatMap(([name, entry]): [string, T][] => {
          const picked = NAME_PATTERN.test(name) ? pick(entry, name) : null;
          return picked === null ? [] : [[name, picked]];
        })
      )
    : {};

const dayFrom = (value: unknown): DayCounts =>
  isRecord(value) &&
  typeof value.day === 'string' &&
  typeof value.runs === 'number' &&
  typeof value.notifications === 'number'
    ? { day: value.day, runs: value.runs, notifications: value.notifications }
    : EMPTY_BOOK.day;

const own = <T>(record: Readonly<Record<string, T>>, name: string): T | undefined =>
  Object.hasOwn(record, name) ? record[name] : undefined;

// The kept worktrees are the one durable field the tick spreads, so a hand-edited one that isn't a list is left out.
const durableFrom = (state: ResponsibilityState): DurableJob => {
  const { worktrees, ...rest } = durableOf(state);
  return isStrings(worktrees) ? { ...rest, worktrees } : rest;
};

const revisionFrom = (value: unknown): number => (Number.isInteger(value) && Number(value) >= 0 ? Number(value) : 0);

// A run its own history already records ended between the two halves' writes: it is over, whatever the live half says.
const settled = (state: ResponsibilityState): ResponsibilityState => {
  const { run, ...rest } = state;
  return run && state.history.some((record) => record.runId === run.id) ? rest : state;
};

/**
 * The book from its two halves' parsed JSON; entries that don't hold a job's state are left out, and so is any live field
 * that doesn't read as its shape (a run and its policy, a pending slot and its events), with a warning, so the rest ticks.
 */
export const parseBook = (durable: unknown, live?: unknown): JobBook => {
  const kept = named(isRecord(durable) ? durable.jobs : undefined, (state) =>
    isJobState(state) ? durableFrom(state) : null
  );
  const going = named(isRecord(live) ? live.jobs : undefined, (state, name) => {
    const picked = liveFrom(state, (field) => ledgerLog.warn(`${name}: its live ${field} didn't read, so it was dropped`));
    return Object.keys(picked).length ? picked : null;
  });
  const events = isRecord(live) && Array.isArray(live.events) ? live.events.filter(isString).slice(-EVENTS_KEPT) : [];
  return {
    day: dayFrom(isRecord(durable) ? durable.day : undefined),
    jobs: Object.fromEntries(
      [...new Set([...Object.keys(kept), ...Object.keys(going)])].map((name) => [
        name,
        settled({ ...EMPTY_STATE, ...own(kept, name), ...own(going, name) })
      ])
    ),
    events,
    ...clocksOf(isRecord(live) ? live : {}),
    revision: revisionFrom(isRecord(live) ? live.revision : undefined)
  };
};

/** The book as its two files hold it: durable first, live second. */
const splitBook = (book: JobBook): { durable: object; live: object } => {
  const jobs = Object.entries(book.jobs);
  return {
    durable: { day: book.day, jobs: Object.fromEntries(jobs.map(([name, state]) => [name, durableOf(state)])) },
    live: {
      jobs: Object.fromEntries(
        jobs.flatMap(([name, state]) => {
          const live = liveOf(state);
          return Object.keys(live).length ? [[name, live]] : [];
        })
      ),
      events: book.events,
      ...clocksOf(book),
      revision: book.revision
    }
  };
};

/** `next` with the revision it takes over `current`: one more when anything else in it changed, the same otherwise. */
export const revised = (current: JobBook, next: JobBook): JobBook => {
  const same = JSON.stringify(splitBook({ ...next, revision: current.revision })) === JSON.stringify(splitBook(current));
  return { ...next, revision: same ? current.revision : current.revision + 1 };
};

const readOr = (path: string): unknown => {
  try {
    return readJsonData(path);
  } catch {
    return undefined;
  }
};

// Losing the live half costs only the runs going now, so one that doesn't parse reads as empty and is written afresh.
const readLive = (path: string): { readonly data: unknown; readonly broken: boolean } => {
  try {
    return { data: readJsonData(path), broken: false };
  } catch (error) {
    ledgerLog.warn(`the job book's live half didn't read, so its runs start empty: ${String(error)}`);
    return { data: undefined, broken: true };
  }
};

/** The book as it stands, either half read as empty when it is missing or can't be read. */
export const readBook = (files: BookFiles = bookFiles()): JobBook => parseBook(readOr(files.jobs), readOr(files.runs));

/**
 * Changes the book under the durable half's lock, deciding against the book as it is now; returns what `change` decided.
 * A change moves the revision on (`revised`, which `change` may apply itself to return the book as written). The durable
 * half is written first: an end recorded there and not yet in the live half is finished by the next end.
 */
export const updateBook = <R>(change: (book: JobBook) => JsonUpdate<JobBook, R>, files: BookFiles = bookFiles()): R =>
  withLease(files.jobs, (held) => {
    const live = readLive(files.runs);
    const current = parseBook(readJsonData(files.jobs), live.data);
    const { next, result } = change(current);
    const [before, after] = [splitBook(current), splitBook(revised(current, next))];
    const halves = [
      [files.jobs, before.durable, after.durable],
      [files.runs, live.broken ? null : before.live, after.live]
    ] as const;
    halves.forEach(([path, was, now]) => {
      if (JSON.stringify(was) !== JSON.stringify(now)) {
        held();
        writeJsonAtomic(path, now);
      }
    });
    return result;
  });

/**
 * Clears a failed job back to idle, as the operator does when its failure needs nothing from them; its history keeps the
 * run that failed. Returns whether it had failed.
 */
export const clearError = (name: string, files: BookFiles = bookFiles()): boolean =>
  updateBook((book) => {
    const state = jobOf(book, name);
    return state.state === RUN_STATE.error
      ? { next: withJob(book, name, { ...state, state: RUN_STATE.idle, lastLine: 'cleared by you' }), result: true }
      : { next: book, result: false };
  }, files);

/** Whether the book holds a job of its own by that name. */
export const hasJob = (book: JobBook, name: string): boolean => Object.hasOwn(book.jobs, name);

/** A job's state in the book, or the empty state when it has none yet. */
export const jobOf = (book: JobBook, name: string): ResponsibilityState => own(book.jobs, name) ?? EMPTY_STATE;

/** The book's counts for `day`; another day's read as zero. */
export const dayOf = (book: JobBook, day: string): DayCounts =>
  book.day.day === day ? book.day : { day, runs: 0, notifications: 0 };

/** The book with one job's state replaced. */
export const withJob = (book: JobBook, name: string, state: ResponsibilityState): JobBook => {
  if (!NAME_PATTERN.test(name)) {
    throw new Error(`not a responsibility name: ${name}`);
  }
  return { ...book, jobs: { ...book.jobs, [name]: state } };
};
