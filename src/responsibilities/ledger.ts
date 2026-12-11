import { FILES } from '@/config';
import { KINDS } from '@/responsibilities/kinds';
import { EMPTY_STATE, RUN_STATE, type Pending, type ResponsibilityState, type Run } from '@/responsibilities/rules';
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
 * `ledger/jobs.json` (tracked in the home's history), and what matters only while something runs in `live/runs.json`.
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
}

/** Where the book's two halves live. */
export interface BookFiles {
  readonly jobs: string;
  readonly runs: string;
}

export const EVENTS_KEPT = 500;

export const EMPTY_BOOK: JobBook = { day: { day: '', runs: 0, notifications: 0 }, jobs: {}, events: [] };

const bookFiles = (): BookFiles => ({ jobs: FILES.JOBS, runs: FILES.RUNS });

const isRunState = (value: unknown): value is ResponsibilityState['state'] =>
  Object.values(RUN_STATE).some((state) => state === value);

/** Whether a value holds the fields every reader of a job's state relies on. */
export const isJobState = (value: unknown): value is ResponsibilityState =>
  isRecord(value) && isRunState(value.state) && typeof value.runsToday === 'number' && Array.isArray(value.history);

const isString = (value: unknown): value is string => typeof value === 'string';

const isRun = (value: unknown): value is Run =>
  isRecord(value) &&
  [value.id, value.job, value.trigger, value.startedAt, value.deadlineAt, value.runner].every(isString) &&
  Object.values(KINDS).some((row) => row.kind === value.kind) &&
  isRecord(value.agent) &&
  isRecord(value.policy);

const isPending = (value: unknown): value is Pending =>
  isRecord(value) && isString(value.trigger) && isString(value.at);

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

// A job's fields that matter only while something runs, each with the check a read from disk passes: its run (prompt,
// policy, worktrees), what waits to run, and the brain's refresh retry, which a restore may forget at one extra try's cost.
const LIVE_FIELDS = { run: isRun, pending: isPending, triedAt: isString, retried: isBoolean } as const;
type LiveField = keyof typeof LIVE_FIELDS;
type LiveJob = Pick<ResponsibilityState, LiveField>;
type DurableJob = Omit<ResponsibilityState, LiveField>;

const isLiveField = (key: string): key is LiveField => Object.hasOwn(LIVE_FIELDS, key);

// Object.fromEntries forgets its keys; what is left of a job's state without its live fields is its durable half.
const durableOf = (state: ResponsibilityState): DurableJob =>
  Object.fromEntries(Object.entries(state).filter(([key]) => !isLiveField(key))) as DurableJob;

const liveFrom = (value: unknown): LiveJob =>
  isRecord(value)
    ? Object.entries(LIVE_FIELDS).reduce<LiveJob>(
        (live, [key, valid]) => (valid(value[key]) ? { ...live, [key]: value[key] } : live),
        {}
      )
    : {};

const liveOf = (state: ResponsibilityState): LiveJob => liveFrom(state);

// The heartbeat's clocks, kept in the live half beside the runs.
const CLOCKS = ['settleUntil', 'wokeAt', 'offAt'] as const;
type Clocks = Pick<JobBook, (typeof CLOCKS)[number]>;

const clocksOf = (source: Partial<Record<keyof Clocks, unknown>>): Clocks =>
  CLOCKS.reduce<Clocks>((clocks, key) => {
    const value = source[key];
    return isString(value) ? { ...clocks, [key]: value } : clocks;
  }, {});

const named = <T>(value: unknown, pick: (entry: unknown) => T | null): Record<string, T> =>
  isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).flatMap(([name, entry]): [string, T][] => {
          const picked = NAME_PATTERN.test(name) ? pick(entry) : null;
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

/** The book from its two halves' parsed JSON; entries that don't hold a job's state are left out. */
export const parseBook = (durable: unknown, live?: unknown): JobBook => {
  const kept = named(isRecord(durable) ? durable.jobs : undefined, (state) =>
    isJobState(state) ? durableOf(state) : null
  );
  const going = named(isRecord(live) ? live.jobs : undefined, (state) => {
    const picked = liveFrom(state);
    return Object.keys(picked).length ? picked : null;
  });
  const events = isRecord(live) && Array.isArray(live.events) ? live.events.filter(isString).slice(-EVENTS_KEPT) : [];
  return {
    day: dayFrom(isRecord(durable) ? durable.day : undefined),
    jobs: Object.fromEntries(
      [...new Set([...Object.keys(kept), ...Object.keys(going)])].map((name) => [
        name,
        { ...EMPTY_STATE, ...own(kept, name), ...own(going, name) }
      ])
    ),
    events,
    ...clocksOf(isRecord(live) ? live : {})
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
      ...clocksOf(book)
    }
  };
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
    log.with('ledger').warn(`the job book's live half didn't read, so its runs start empty: ${String(error)}`);
    return { data: undefined, broken: true };
  }
};

/** The book as it stands, either half read as empty when it is missing or can't be read. */
export const readBook = (files: BookFiles = bookFiles()): JobBook => parseBook(readOr(files.jobs), readOr(files.runs));

/**
 * Changes the book under the durable half's lock, deciding against the book as it is now; returns what `change` decided.
 * The durable half is written first: an end recorded there and not yet in the live half is finished by the next end.
 */
export const updateBook = <R>(change: (book: JobBook) => JsonUpdate<JobBook, R>, files: BookFiles = bookFiles()): R =>
  withLease(files.jobs, (held) => {
    const live = readLive(files.runs);
    const current = parseBook(readJsonData(files.jobs), live.data);
    const { next, result } = change(current);
    const [before, after] = [splitBook(current), splitBook(next)];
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
