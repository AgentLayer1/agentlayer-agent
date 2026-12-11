import { FILES } from '@/config';
import { EMPTY_STATE, RUN_STATE, type ResponsibilityState } from '@/responsibilities/rules';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { isRecord } from '@/shared/json-block';
import { updateJson, type JsonUpdate } from '@/shared/update-json';
import { readFileSync } from 'node:fs';

export interface DayCounts {
  readonly day: string;
  readonly runs: number;
  readonly notifications: number;
}

/**
 * The job book, `.state/ledger/jobs.json`: every job's runtime state, the home's counts for the day, and the ids of the
 * last inbox events taken. One file, changed only through `updateBook`, so no reader sees half of an update.
 */
export interface JobBook {
  readonly day: DayCounts;
  readonly jobs: Readonly<Record<string, ResponsibilityState>>;
  readonly events: readonly string[];
  /** Until when nothing starts, after the machine woke from sleep. */
  readonly settleUntil?: string;
  /** When the interval jobs last came due, while the home was in use. */
  readonly wokeAt?: string;
}

export const EVENTS_KEPT = 500;

export const EMPTY_BOOK: JobBook = { day: { day: '', runs: 0, notifications: 0 }, jobs: {}, events: [] };

const isRunState = (value: unknown): value is ResponsibilityState['state'] =>
  Object.values(RUN_STATE).some((state) => state === value);

/** Whether a value holds the fields every reader of a job's state relies on. */
export const isJobState = (value: unknown): value is ResponsibilityState =>
  isRecord(value) && isRunState(value.state) && typeof value.runsToday === 'number' && Array.isArray(value.history);

const dayFrom = (value: unknown): DayCounts =>
  isRecord(value) &&
  typeof value.day === 'string' &&
  typeof value.runs === 'number' &&
  typeof value.notifications === 'number'
    ? { day: value.day, runs: value.runs, notifications: value.notifications }
    : EMPTY_BOOK.day;

/** A book read from parsed JSON; entries that don't hold a job's state are left out. */
export const parseBook = (data: unknown): JobBook => {
  if (!isRecord(data)) {
    return EMPTY_BOOK;
  }
  const jobs = isRecord(data.jobs)
    ? Object.fromEntries(
        Object.entries(data.jobs).flatMap(([name, state]): [string, ResponsibilityState][] =>
          NAME_PATTERN.test(name) && isJobState(state) ? [[name, state]] : []
        )
      )
    : {};
  const events = Array.isArray(data.events)
    ? data.events.filter((id): id is string => typeof id === 'string').slice(-EVENTS_KEPT)
    : [];
  return {
    day: dayFrom(data.day),
    jobs,
    events,
    ...(typeof data.settleUntil === 'string' ? { settleUntil: data.settleUntil } : {}),
    ...(typeof data.wokeAt === 'string' ? { wokeAt: data.wokeAt } : {})
  };
};

/** The book as it stands, or the empty book when it is missing or can't be read. */
export const readBook = (path: string = FILES.JOBS): JobBook => {
  try {
    return parseBook(JSON.parse(readFileSync(path, 'utf-8')));
  } catch {
    return EMPTY_BOOK;
  }
};

/** Changes the book under its lock, deciding against the book as it is now; returns what `change` decided. */
export const updateBook = <R>(change: (book: JobBook) => JsonUpdate<JobBook, R>, path: string = FILES.JOBS): R =>
  updateJson(path, parseBook, change);

/** A job's state in the book, or the empty state when it has none yet. */
export const jobOf = (book: JobBook, name: string): ResponsibilityState => book.jobs[name] ?? EMPTY_STATE;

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

/** Changes one job's state under the book's lock; returns its new state. */
export const updateJob = (
  name: string,
  change: (state: ResponsibilityState) => ResponsibilityState,
  path: string = FILES.JOBS
): ResponsibilityState =>
  updateBook((book) => {
    const next = change(jobOf(book, name));
    return { next: withJob(book, name, next), result: next };
  }, path);
