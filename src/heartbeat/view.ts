import { FILES } from '@/config';
import { DAILY_CAP } from '@/notes/rules';
import { KINDS } from '@/responsibilities/kinds';
import { type JobBook } from '@/responsibilities/ledger';
import { type ResponsibilityCard } from '@/responsibilities/view';
import type { SessionPlace } from '@/sessions/launch';
import { isRecord } from '@/shared/json-block';
import { writeFileAtomic } from '@/shared/utils';
import { LIVE_MS } from '../../mods/heartbeat/contract';
import { STANDING_OF, STANDINGS, type Group, type Standing } from '../../mods/shared/lanes';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HOME_DAILY_RUNS } from './decide';

const NEXT_SHOWN = 5;
const RECENT_SHOWN = 30;

/** Where the runner's tab sits in a launcher: the tab the cmux sidebar's buttons type into. */
export interface RunnerPlace {
  readonly cmux?: { readonly surfaceId: string; readonly workspaceId: string };
}

/** The runner tab's lock, as its mod writes `live/runner.json`. */
export interface RunnerFile {
  readonly token: string;
  readonly session: string;
  readonly title: string;
  readonly since: string;
  readonly beatAt: string;
  readonly every: number;
  readonly place?: RunnerPlace;
}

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
  /** When the runner was turned off on purpose; any later tick clears it. */
  readonly offAt?: string;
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
  readonly needsRunner: (job: string) => boolean;
  readonly day: string;
  readonly refreshedAt: string;
  readonly notesSent: number;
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
    runner,
    running: jobs.flatMap(([job, state]) =>
      state.run && !KINDS[state.run.kind].postsCard
        ? [{ job, trigger: state.run.trigger, startedAt: state.run.startedAt, deadlineAt: state.run.deadlineAt }]
        : []
    ),
    waiting: jobs.filter(([job, state]) => state.pending !== undefined && input.needsRunner(job)).map(([job]) => job),
    next: cards
      .flatMap((card) => (card.nextDueAt ? [{ job: card.name, at: card.nextDueAt }] : []))
      .sort((first, second) => first.at.localeCompare(second.at))
      .slice(0, NEXT_SHOWN),
    today: {
      runs: book.day.day === input.day ? book.day.runs : 0,
      cap: HOME_DAILY_RUNS,
      notes: { sent: input.notesSent, cap: DAILY_CAP },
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

/** Writes the view as JSON, and as a script `dashboard.html` loads from disk. */
export const writeView = (view: HeartbeatView): void => {
  const json = JSON.stringify(view);
  writeFileAtomic(FILES.HEARTBEAT_VIEW, `${json}\n`);
  writeFileAtomic(FILES.HEARTBEAT_VIEW_JS, `window.agentlayerHeartbeat = ${json};\n`);
};

const isRunnerFile = (value: unknown): value is RunnerFile =>
  isRecord(value) &&
  typeof value.token === 'string' &&
  typeof value.session === 'string' &&
  typeof value.title === 'string' &&
  typeof value.since === 'string' &&
  typeof value.beatAt === 'string' &&
  typeof value.every === 'number';

const placeOf = (value: unknown): RunnerPlace | undefined => {
  const cmux = isRecord(value) ? value.cmux : undefined;
  return isRecord(cmux) && typeof cmux.surfaceId === 'string' && typeof cmux.workspaceId === 'string'
    ? { cmux: { surfaceId: cmux.surfaceId, workspaceId: cmux.workspaceId } }
    : undefined;
};

/** The runner tab's lock, or null when no tab holds it or it can't be read; a place it can't read is left out. */
export const readRunner = (path: string = FILES.RUNNER): RunnerFile | null => {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    if (!isRunnerFile(data)) {
      return null;
    }
    const { place: _place, ...lock } = data;
    const place = placeOf(Reflect.get(data, 'place'));
    return place ? { ...lock, place } : lock;
  } catch {
    return null;
  }
};

/** The runner's tab in cmux, where the sidebar's buttons type; null when no runner holds the lock from a cmux tab. */
export const runnerTab = (runner: RunnerFile | null): SessionPlace | null => {
  const cmux = runner?.place?.cmux;
  return cmux ? { adapter: 'cmux', surfaceId: cmux.surfaceId, workspaceId: cmux.workspaceId } : null;
};

/** Whether a runner's beat is fresh enough that it is still there. */
export const runnerLive = (runner: RunnerFile | null, now: Date): boolean =>
  runner !== null && now.getTime() - Date.parse(runner.beatAt) <= LIVE_MS;

/** The runner as a tick at `tickedAt` judges its lock: live while the beat was within `LIVE_MS` of the tick. */
export const viewRunner = (runner: RunnerFile | null, tickedAt: string): HeartbeatView['runner'] =>
  runner
    ? { title: runner.title, session: runner.session, beatAt: runner.beatAt, live: runnerLive(runner, new Date(tickedAt)) }
    : null;
