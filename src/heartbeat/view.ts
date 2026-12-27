import { FILES } from '@/config';
import { KINDS } from '@/responsibilities/kinds';
import { type JobBook } from '@/responsibilities/ledger';
import { type ResponsibilityCard } from '@/responsibilities/view';
import { isRecord } from '@/shared/json-block';
import { writeFileAtomic } from '@/shared/utils';
import { isLive, parseLock, type RunnerLock } from '../../mods/heartbeat/contract';
import { STANDING_OF, STANDINGS, type Group, type Standing } from '../../mods/shared/lanes';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HOME_DAILY_RUNS } from './decide';

const NEXT_SHOWN = 5;
const RECENT_SHOWN = 30;

export interface ViewCard {
  readonly name: string;
  readonly title: string;
  readonly group: Group;
  readonly dot: string;
  readonly line: string;
  readonly nextDueAt?: string;
  readonly runningSince?: string;
  readonly waitingSince?: string;
}

/** What every surface draws the heartbeat from: written by each tick, read by the dashboard, sidebar, status line and band. */
export interface HeartbeatView {
  readonly v: 1;
  readonly tickedAt: string;
  /** The job book's revision when the view was made; a runner ticks when it is newer than its last answer's. */
  readonly revision: number;
  /** When the heartbeat was turned off on purpose; any later tick clears it. */
  readonly offAt?: string;
  /** Set when the last tick came from something that runs only checks, and never a model. */
  readonly checks?: true;
  /** The runner lock as this tick found it: `live` while its beat was within `LIVE_MS` of `tickedAt`. */
  readonly runner: { readonly title: string; readonly session: string; readonly beatAt: string; readonly live: boolean } | null;
  readonly running: readonly {
    readonly job: string;
    readonly trigger: string;
    readonly startedAt: string;
    readonly deadlineAt: string;
  }[];
  /** Jobs whose model work waits in its slot: for a runner, the queue, the brain or the settle after a gap. */
  readonly waiting: readonly string[];
  readonly next: readonly { readonly job: string; readonly at: string }[];
  readonly today: {
    readonly runs: number;
    readonly cap: number;
    readonly notes: { readonly sent: number; readonly cap: number };
    readonly refreshedAt: string;
  };
  readonly jobs: Readonly<Record<Standing, readonly ViewCard[]>>;
  readonly recent: readonly {
    readonly job: string;
    readonly at: string;
    readonly outcome: string;
    readonly line: string;
    /** The run's report, an absolute path. */
    readonly report?: string;
  }[];
  readonly inbox: { readonly waiting: number; readonly rejected: number };
}

export interface ViewInput {
  readonly tickedAt: string;
  readonly book: JobBook;
  readonly cards: readonly ResponsibilityCard[];
  /** The runner as the last tick judged it (`viewRunner`): a view built between ticks keeps that tick's. */
  readonly runner: HeartbeatView['runner'];
  /** Whether that tick runs only checks. */
  readonly checks?: boolean;
  readonly needsRunner: (job: string) => boolean;
  readonly day: string;
  readonly refreshedAt: string;
  readonly notes: { readonly sent: number; readonly cap: number };
  readonly inbox: { readonly waiting: number; readonly rejected: number };
  /** The folder a run's report path is relative to. */
  readonly reportsRoot: string;
}

/** The view of a book and its cards, small enough for a status line to read every few seconds. */
export const buildView = (input: ViewInput): HeartbeatView => {
  const { book, cards, runner } = input;
  const jobs = Object.entries(book.jobs);
  const slim = (card: ResponsibilityCard): ViewCard => ({
    name: card.name,
    title: card.title,
    group: card.group,
    dot: card.dot,
    line: card.line,
    ...(card.nextDueAt ? { nextDueAt: card.nextDueAt } : {}),
    ...(card.runningSince ? { runningSince: card.runningSince } : {}),
    ...(card.waitingSince ? { waitingSince: card.waitingSince } : {})
  });
  const byStanding = (standing: Standing): ViewCard[] =>
    cards.filter((card) => STANDING_OF[card.group] === standing).map(slim);
  const runs = jobs.flatMap(([job, state]) =>
    state.history.map((record) => ({
      job,
      at: record.at,
      outcome: record.outcome,
      line: record.line,
      ...(record.report ? { report: resolve(input.reportsRoot, record.report) } : {})
    }))
  );
  const skips = jobs.flatMap(([job, state]) =>
    state.skipped ? [{ job, at: state.skipped.at, outcome: 'skipped', line: state.skipped.why }] : []
  );
  return {
    v: 1,
    tickedAt: input.tickedAt,
    revision: book.revision,
    ...(book.offAt ? { offAt: book.offAt } : {}),
    ...(input.checks ? { checks: true } : {}),
    runner,
    running: jobs.flatMap(([job, state]) =>
      state.run && !KINDS[state.run.kind].postsCard
        ? [{ job, trigger: state.run.trigger, startedAt: state.run.startedAt, deadlineAt: state.run.deadlineAt }]
        : []
    ),
    // Just after a wake, checks alone still hold model work in case a runner returns, which is no promise to run it.
    waiting: isChecksOnly({ checks: input.checks, runner, offAt: book.offAt })
      ? []
      : jobs.filter(([job, state]) => state.pending !== undefined && input.needsRunner(job)).map(([job]) => job),
    next: cards
      .flatMap((card) => (card.nextDueAt ? [{ job: card.name, at: card.nextDueAt }] : []))
      .sort((first, second) => first.at.localeCompare(second.at))
      .slice(0, NEXT_SHOWN),
    today: {
      runs: book.day.day === input.day ? book.day.runs : 0,
      cap: HOME_DAILY_RUNS,
      notes: input.notes,
      refreshedAt: input.refreshedAt
    },
    jobs: { 'needs-you': byStanding('needs-you'), on: byStanding('on'), off: byStanding('off') },
    recent: [...runs, ...skips].sort((first, second) => second.at.localeCompare(first.at)).slice(0, RECENT_SHOWN),
    inbox: input.inbox
  };
};

const isView = (value: unknown): value is HeartbeatView =>
  isRecord(value) &&
  value.v === 1 &&
  typeof value.tickedAt === 'string' &&
  isRecord(value.today) &&
  isRecord(value.jobs) &&
  STANDINGS.every((standing) => isRecord(value.jobs) && Array.isArray(value.jobs[standing])) &&
  Array.isArray(value.running) &&
  Array.isArray(value.waiting) &&
  Array.isArray(value.next);

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

// The runner as a saved view holds it, live exactly when `healthOf` would read it live.
const savedRunner = (value: unknown): HeartbeatView['runner'] =>
  isRecord(value)
    ? { title: text(value.title), session: text(value.session), beatAt: text(value.beatAt), live: value.live === true }
    : null;

/** The last view a tick wrote, or null when none has (the heartbeat is off) or it can't be read. */
export const readView = (path: string = FILES.HEARTBEAT_VIEW): HeartbeatView | null => {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    return isView(data)
      ? {
          ...data,
          revision: Number.isInteger(data.revision) && data.revision >= 0 ? data.revision : 0,
          runner: savedRunner(Reflect.get(data, 'runner'))
        }
      : null;
  } catch {
    return null;
  }
};

interface Engine {
  readonly checks?: boolean;
  readonly runner: HeartbeatView['runner'];
  readonly offAt?: string;
}

/**
 * Whether what ticks this home runs only checks, so no work that needs a model will happen. However long ago the last
 * tick was: a Mac that slept wakes to the same heartbeat.
 */
export const isChecksOnly = (view: Engine | null = readView()): boolean =>
  view?.checks === true && view.runner?.live !== true && !view.offAt;

/** Writes the view as JSON, and as a script `dashboard.html` loads from disk. */
export const writeView = (view: HeartbeatView): void => {
  const json = JSON.stringify(view);
  writeFileAtomic(FILES.HEARTBEAT_VIEW, `${json}\n`);
  writeFileAtomic(FILES.HEARTBEAT_VIEW_JS, `window.agentlayerHeartbeat = ${json};\n`);
};

/** The runner tab's lock, read as its mod reads it, or null when no tab holds it or it can't be read. */
export const readRunner = (path: string = FILES.RUNNER): RunnerLock | null => {
  try {
    return parseLock(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
};

/** Whether a runner's beat is fresh enough that it is still there. */
export const runnerLive = (runner: RunnerLock | null, now: Date): boolean =>
  runner !== null && isLive(runner, now.getTime());

/** The runner as a tick at `tickedAt` judges its lock: live while the beat was within `LIVE_MS` of the tick. */
export const viewRunner = (runner: RunnerLock | null, tickedAt: string): HeartbeatView['runner'] =>
  runner
    ? { title: runner.title, session: runner.session, beatAt: runner.beatAt, live: runnerLive(runner, new Date(tickedAt)) }
    : null;
