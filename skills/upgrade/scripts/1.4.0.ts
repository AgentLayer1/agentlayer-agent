#!/usr/bin/env bun
/**
 * Upgrade migration for v1.4.0: `.state/` gets drawers. The decks and notices merge into `ledger/`, rebuildable files are
 * deleted (their readers rebuild them in `cache/`), and running state that can't be rebuilt moves into `live/`.
 *
 * Steps run in order; each is idempotent, so a re-run after a failure finishes the job. `ledger/layout.json` is written
 * last, as the commit marker. A root deck is claimed by a rename before it merges, and a folder takes its old path, so a
 * session still on old code fails loudly at its next write (a rename onto a folder fails) instead of starting a second
 * deck; one that wrote a new deck in between is left and reported for a re-run. The old per-job files fold into the job book
 * (`ledger/jobs.json`) and pending Run now requests become inbox events. A job an old tab may still be running refuses the
 * upgrade, changing nothing; `AGENT_UPGRADE_OPTIONS` may carry `pruneBackups: true`. Before any of that, a Codex home
 * still on the old default model (`gpt-6.2-sol`) moves to `gpt-6.3-astra`; any other model is the operator's and stays.
 * Last, the Slack sign-in and channel map become the first of many workspaces' (`slack-workspaces.ts`).
 *
 * Run by the upgrade skill via `run_upgrade`. Contract: prints a single-line JSON report as its LAST stdout line; exits
 * non-zero on failure.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { emitEvent } from '../../../src/heartbeat/inbox';
import { hasJob, isJobState, jobOf, updateBook, withJob, type BookFiles, type DayCounts } from '../../../src/responsibilities/ledger';
import { RUN_STATE, type ResponsibilityState } from '../../../src/responsibilities/rules';
import { MAX_TIMEOUT_MINUTES, NAME_PATTERN } from '../../../src/responsibilities/schema';
import { todayDate } from '../../../src/shared/date';
import { appendFileSync, cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from '../../../src/shared/home-files';
import { RUNTIME_DIR, pluginName, recordedPlugin } from '../../../src/shared/naming';
import { updateJson } from '../../../src/shared/update-json';
import { migrateSlackWorkspaces } from './slack-workspaces';

const VERSION = '1.4.0';
const LAYOUT = 2;
const HOME = resolve(process.env.AGENT_HOME?.trim() || process.cwd());
const STATE = join(HOME, RUNTIME_DIR);
const LEDGER = join(STATE, 'ledger');
const LIVE = join(STATE, 'live');
const CAPTURE = join(LIVE, 'capture');
const UPDATES = join(STATE, 'updates');
const OLD_JOBS = join(STATE, 'responsibilities');
const OLD_DAY = join(OLD_JOBS, '_day.json');
const OLD_REQUESTS = join(OLD_JOBS, 'requests');
const BOOK = join(LEDGER, 'jobs.json');
const BOOK_FILES: BookFiles = { jobs: BOOK, runs: join(LIVE, 'heartbeat', 'runs.json') };
const INBOX = join(STATE, 'inbox');
const LOST_LINE = `error: lost before the ${VERSION} upgrade`;
const SYNC_LIVE_MS = 60 * 60_000;
const PROMPT_KEEP_MS = 24 * 60 * 60_000;
const BACKUPS_KEPT = 10;
const CAPTURE_LOCK_STALE_MS = 10_000;
const CAPTURE_LOCK_WAIT_MS = 5_000;
const CODEX_CONFIG = join(HOME, '.codex', 'config.toml');
const RETIRED_CODEX_MODEL = 'gpt-6.2-sol';
const CODEX_MODEL = 'gpt-6.3-astra';
// Top-level keys precede every table, so when the home's model is Sol 6.2 this first match is it.
const RETIRED_MODEL_LINE = /^(\s*model\s*=\s*)(["'])gpt-6\.2-sol\2/m;

interface Options {
  pruneBackups: boolean;
}

interface Report {
  merged: string[];
  moved: string[];
  deleted: string[];
  pruned: string[];
  conflicts: string[];
}

interface Run {
  options: Options;
  backup: string;
}

interface CodexModel {
  action: 'no-codex-config' | 'kept' | 'switched';
  model?: unknown;
}

type Step = (run: Run) => Partial<Report>;

type Json = Record<string, unknown>;

const EMPTY: Report = { merged: [], moved: [], deleted: [], pruned: [], conflicts: [] };

const rel = (path: string): string => relative(HOME, path);

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const optionsOf = (): Options => {
  try {
    const parsed: unknown = JSON.parse(process.env.AGENT_UPGRADE_OPTIONS || '{}');
    return { pruneBackups: isRecord(parsed) && parsed.pruneBackups === true };
  } catch {
    return { pruneBackups: false };
  }
};

const ageMs = (path: string): number | null => {
  const found = statSync(path, { throwIfNoEntry: false });
  return found ? Date.now() - found.mtimeMs : null;
};

const filesUnder = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, encoding: 'utf-8' })
        .map((name) => join(dir, name))
        .filter((path) => statSync(path).isFile())
    : [];

const entriesOf = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).map((name) => join(dir, name)) : []);

const removeEmptyDirs = (dir: string): void => {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return;
  }
  readdirSync(dir).forEach((name) => removeEmptyDirs(join(dir, name)));
  if (readdirSync(dir).length === 0) {
    rmSync(dir, { recursive: true });
  }
};

const refusal = (): string | null => {
  const owner = recordedPlugin(STATE);
  if (owner !== pluginName()) {
    return `${rel(join(STATE, 'version.json'))} records ${owner ? `"${owner}"` : 'no plugin'}, not ${pluginName()}: this isn't its home.`;
  }
  const busy = [OLD_SYNC_LOCK, join(LIVE, 'sync.lock')].find((lock) => {
    const age = ageMs(lock);
    return age !== null && age < SYNC_LIVE_MS;
  });
  return busy ? `A sync or brain refresh is running (${rel(busy)}); run the upgrade once it ends.` : null;
};

const MOVED_MARK = 'moved to .state/ledger/';

const markerOf = (name: string): string => `${MOVED_MARK}${name} by the ${VERSION} upgrade; restart this session\n`;

const DECKS = ['proposals.json', 'notes.json', 'notices.json'] as const;
type Deck = (typeof DECKS)[number];

const CLAIMED = '.upgrade-claimed';

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

// The one-line marker an earlier build of this upgrade wrote; an old writer could replace it, so it becomes the folder.
const isLineMarker = (path: string): boolean => isFile(path) && readFileSync(path, 'utf-8').startsWith(MOVED_MARK);

const deckWaits = (name: Deck): boolean =>
  existsSync(join(STATE, `${name}${CLAIMED}`)) || (isFile(join(STATE, name)) && !isLineMarker(join(STATE, name)));

const waitingDecks = (): Deck[] => DECKS.filter(deckWaits);

const byId = (items: unknown): Json[] => (Array.isArray(items) ? items.filter(isRecord) : []);

const sameJson = (first: unknown, second: unknown): boolean => JSON.stringify(first) === JSON.stringify(second);

// The old deck's history keeps its place; an id both hold takes the ledger's copy.
const unionById = (old: unknown, current: unknown): { items: Json[]; clashes: string[] } => {
  const ledger = byId(current);
  const ledgerIds = new Map(ledger.map((item) => [String(item.id), item]));
  const kept = byId(old).map((item) => ledgerIds.get(String(item.id)) ?? item);
  const oldIds = new Set(byId(old).map((item) => String(item.id)));
  const clashes = byId(old)
    .filter((item) => ledgerIds.has(String(item.id)) && !sameJson(item, ledgerIds.get(String(item.id))))
    .map((item) => String(item.id));
  return { items: [...kept, ...ledger.filter((item) => !oldIds.has(String(item.id)))], clashes };
};

const keyUnion = (old: Json, current: Json): Json =>
  Object.fromEntries(
    [...new Set([...Object.keys(old), ...Object.keys(current)])].map((key) => {
      const [before, after] = [old[key], current[key]];
      return [key, isRecord(before) && isRecord(after) ? { ...before, ...after } : (after ?? before)];
    })
  );

const mergeDeck = (name: Deck, old: Json, current: Json): { next: Json; clashes: string[] } => {
  if (name === 'notices.json') {
    return { next: keyUnion(old, current), clashes: [] };
  }
  const list = name === 'proposals.json' ? 'proposals' : 'notes';
  const { items, clashes } = unionById(old[list], current[list]);
  return { next: { ...keyUnion(old, current), [list]: items }, clashes: clashes.map((id) => `${name}: ${id} (kept the ledger's copy)`) };
};

const readOld = (path: string): Json => {
  const parsed: unknown = (() => {
    try {
      return JSON.parse(readFileSync(path, 'utf-8'));
    } catch {
      return null;
    }
  })();
  if (!isRecord(parsed)) {
    throw new Error(`${rel(path)} is not a JSON object; fix or remove it, then run the upgrade again.`);
  }
  return parsed;
};

// Claimed by a rename before it is read, as a capture queue is: a write old code makes after the claim lands in a new
// file at the old path, never in the copy being merged. A claim a stopped run left is merged first.
const claimDeck = (name: Deck): string | null => {
  const from = join(STATE, name);
  const claimed = `${from}${CLAIMED}`;
  if (existsSync(claimed)) {
    return claimed;
  }
  if (isLineMarker(from)) {
    rmSync(from);
    return null;
  }
  if (!isFile(from)) {
    return null;
  }
  renameSync(from, claimed);
  return claimed;
};

// A folder at the old path, made only where nothing stands, so every old writer's rename onto it fails; a deck old code
// wrote since the claim is left for the next run.
const markDeck = (name: Deck): Partial<Report> => {
  const from = join(STATE, name);
  if (existsSync(from)) {
    return isFile(from)
      ? { conflicts: [`${rel(from)}: a session still on old code wrote it during the upgrade; restart open sessions and run the upgrade again`] }
      : {};
  }
  mkdirSync(from);
  writeFileSync(join(from, 'MOVED'), markerOf(name), { flag: 'wx' });
  return {};
};

const mergeDecks: Step = () =>
  combine(
    DECKS.map((name): Partial<Report> => {
      const claimed = claimDeck(name);
      if (!claimed) {
        return markDeck(name);
      }
      const old = readOld(claimed);
      const clashes = updateJson(
        join(LEDGER, name),
        (data) => (isRecord(data) ? data : {}),
        (current) => {
          const merged = mergeDeck(name, old, current);
          return { next: merged.next, result: merged.clashes };
        }
      );
      rmSync(claimed);
      return combine([
        { merged: [`${rel(join(STATE, name))} → ${rel(join(LEDGER, name))}`], conflicts: clashes },
        markDeck(name)
      ]);
    })
  );

// 1.3 kept a file per session at `live/<host>-<session>.json`; the runner's lock at `live/heartbeat/runner.json` is new, and stays.
const OLD_SESSION_FILE = /^(claude|codex|antigravity)-.+\.json$/;

const deleteDerived: Step = () => {
  const oldSessions = entriesOf(LIVE).filter((path) => OLD_SESSION_FILE.test(basename(path)) && statSync(path).isFile());
  const derived = [
    join(STATE, 'lint.md'),
    join(STATE, 'attention'),
    join(STATE, 'appstore'),
    join(STATE, 'work.json'),
    join(STATE, 'responsibilities', '_roots.json'),
    ...oldSessions
  ].filter((path) => existsSync(path));
  derived.forEach((path) => rmSync(path, { recursive: true, force: true }));
  return { deleted: derived.map(rel) };
};

type Move = (source: string, target: string) => Partial<Report>;

// A target that already holds the same bytes drops the source; one that differs leaves it where it is, reported.
const moveFile: Move = (source, target) => {
  if (existsSync(target)) {
    if (readFileSync(source).equals(readFileSync(target))) {
      rmSync(source);
      return {};
    }
    return { conflicts: [`${rel(source)}: ${rel(target)} already differs; left in place`] };
  }
  mkdirSync(dirname(target), { recursive: true });
  renameSync(source, target);
  return { moved: [`${rel(source)} → ${rel(target)}`] };
};

// A conversation's cursor a session open across the update already rewrote at its new path wins: the cursor itself lives
// in the session index, and `ackedSize` is only a hint.
const moveCursor: Move = (source, target) => {
  if (!existsSync(target)) {
    return moveFile(source, target);
  }
  rmSync(source);
  return { deleted: [`${rel(source)} (its session already wrote ${rel(target)})`] };
};

const moveTree = (from: string, to: string, move: Move = moveFile): Partial<Report> => {
  const report = combine(filesUnder(from).map((source) => move(source, join(to, relative(from, source)))));
  removeEmptyDirs(from);
  return report;
};

// Session capture's own lock: a folder made atomically, holding its holder's token, stale after ten seconds.
const takeCaptureLock = (folder: string): (() => void) => {
  const lock = join(folder, 'capture.lock');
  const owner = join(lock, 'owner');
  const token = `${process.pid}-${randomUUID()}`;
  mkdirSync(folder, { recursive: true });
  const deadline = Date.now() + CAPTURE_LOCK_WAIT_MS;
  const take = (): void => {
    try {
      mkdirSync(lock);
      writeFileSync(owner, token);
      return;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error;
      }
    }
    const age = ageMs(lock);
    if (age !== null && age > CAPTURE_LOCK_STALE_MS) {
      rmSync(lock, { recursive: true, force: true });
    } else if (Date.now() >= deadline) {
      throw new Error(`Session capture is busy (${rel(lock)}); run the upgrade again in a moment.`);
    } else {
      sleep(50);
    }
    take();
  };
  take();
  return () => {
    if (existsSync(owner) && readFileSync(owner, 'utf-8') === token) {
      rmSync(lock, { recursive: true, force: true });
    }
  };
};

const isQueue = (name: string): boolean => name.startsWith('capture-pending') && name.endsWith('.jsonl');

const FRAGMENT = '.upgrade-fragment';

const isFragment = (name: string): boolean => name.endsWith(FRAGMENT) && isQueue(name.slice(0, -FRAGMENT.length));

const queuesIn = (): string[] => entriesOf(STATE).filter((path) => isQueue(relative(STATE, path)));

const fragmentsIn = (): string[] => entriesOf(STATE).filter((path) => isFragment(relative(STATE, path)));

// A writer that opened the queue just before its claim still lands its line in the fragment, so the fragment is read
// until it stops growing before it goes.
const SETTLE_MS = 25;
const drainFrom = (fragment: string, target: string, offset: number): void => {
  const data = readFileSync(fragment);
  if (data.length === offset) {
    return;
  }
  appendFileSync(target, data.subarray(offset));
  sleep(SETTLE_MS);
  drainFrom(fragment, target, data.length);
};

// Appended to its queue's new home, never renamed over it, so a line a new hook writes there meanwhile is kept.
const drainFragment = (fragment: string): Partial<Report> => {
  const name = relative(STATE, fragment).slice(0, -FRAGMENT.length);
  const target = join(CAPTURE, name);
  const existed = existsSync(target);
  mkdirSync(dirname(target), { recursive: true });
  drainFrom(fragment, target, 0);
  rmSync(fragment);
  return { moved: [`${rel(join(STATE, name))} → ${rel(target)}${existed ? ' (appended)' : ''}`] };
};

// Claimed by a rename before it is read: a session on old code that appends after it writes a new file at the old path,
// which the next run drains, instead of a line lost between a copy and a delete.
const claimQueue = (queue: string): string => {
  const fragment = `${queue}${FRAGMENT}`;
  renameSync(queue, fragment);
  return fragment;
};

const moveCapture: Step = () => {
  if (queuesIn().length === 0 && fragmentsIn().length === 0 && !existsSync(join(STATE, 'conversations'))) {
    return {};
  }
  const releases = [takeCaptureLock(STATE), takeCaptureLock(CAPTURE)];
  try {
    // A fragment already here is from a run that stopped between its claim and its append.
    const drained = [...fragmentsIn().map(drainFragment), ...queuesIn().map(claimQueue).map(drainFragment)];
    const conversations = moveTree(join(STATE, 'conversations'), join(CAPTURE, 'conversations'), moveCursor);
    const reappeared = queuesIn().map(
      (queue) => `${rel(queue)}: a session still on old code wrote it during the upgrade; restart open sessions and run the upgrade again`
    );
    return combine([...drained, conversations, { conflicts: reappeared }]);
  } finally {
    releases.forEach((release) => release());
  }
};

const moveScratch: Step = () => moveTree(join(STATE, 'responsibilities', 'scratch'), join(LIVE, 'scratch'));

const movePrompts: Step = () => {
  const folder = join(STATE, 'proposals');
  const prompts = entriesOf(folder).filter((path) => path.endsWith('.prompt'));
  const stale = prompts.filter((path) => (ageMs(path) ?? 0) > PROMPT_KEEP_MS);
  stale.forEach((path) => rmSync(path, { force: true }));
  const report = combine([
    { deleted: stale.map(rel) },
    ...prompts.filter((path) => !stale.includes(path)).map((path) => moveFile(path, join(LIVE, 'prompts', relative(folder, path))))
  ]);
  removeEmptyDirs(folder);
  return report;
};

// The 1.3 binding gone, a tab still bound to it stands down at its next tick, and /heartbeat takes the runner lock.
const endOldBinding: Step = () => {
  const binding = join(STATE, 'heartbeat.json');
  if (!existsSync(binding)) {
    return {};
  }
  rmSync(binding, { force: true });
  return { deleted: [rel(binding)] };
};

const reviewBackups = (): string[] => entriesOf(STATE).filter((path) => relative(STATE, path).startsWith('review.json.bak-'));

const OLD_SYNC_LOCK = join(STATE, 'sync.lock');

const deleteJunk: Step = () => {
  const config = join(STATE, 'config');
  const junk = [
    ...legacyCaches(),
    join(STATE, '.DS_Store'),
    ...reviewBackups(),
    // `refusal` has already turned away a lock touched within the hour, so one still here is a dead sync's.
    ...((ageMs(OLD_SYNC_LOCK) ?? 0) >= SYNC_LIVE_MS ? [OLD_SYNC_LOCK] : []),
    ...(existsSync(config) && statSync(config).isDirectory() && readdirSync(config).length === 0 ? [config] : [])
  ].filter((path) => existsSync(path));
  junk.forEach((path) => rmSync(path, { recursive: true, force: true }));
  return { deleted: junk.map(rel) };
};

const pruneBackups: Step = ({ options, backup }) => {
  if (!options.pruneBackups) {
    return {};
  }
  const folders = entriesOf(UPDATES)
    .filter((path) => statSync(path).isDirectory())
    .sort((first, second) => statSync(second).mtimeMs - statSync(first).mtimeMs);
  const pruned = folders.slice(BACKUPS_KEPT).filter((path) => path !== backup);
  pruned.forEach((path) => rmSync(path, { recursive: true, force: true }));
  return { pruned: pruned.map(rel) };
};

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return undefined;
  }
};

// The scheduler's own files start with `_`, which no job name can. Before that, its roots cache and day's counts were
// `roots.json` and `day.json`, names a job can take too, so those two are junk only while they hold the old shape.
const LEGACY_SHAPES: readonly { readonly path: string; readonly holds: (value: Json) => boolean }[] = [
  { path: join(OLD_JOBS, 'roots.json'), holds: (value) => typeof value.at === 'number' && Array.isArray(value.plugins) },
  {
    path: join(OLD_JOBS, 'day.json'),
    holds: (value) => typeof value.day === 'string' && typeof value.runs === 'number' && typeof value.notifications === 'number'
  }
];

const legacyCaches = (): string[] =>
  LEGACY_SHAPES.flatMap(({ path, holds }) => {
    const value = existsSync(path) ? readJson(path) : undefined;
    return isRecord(value) && asBookState(value) === null && holds(value) ? [path] : [];
  });

const oldJobFiles = (): { name: string; path: string }[] => {
  const caches = legacyCaches();
  return entriesOf(OLD_JOBS)
    .filter((path) => path.endsWith('.json') && statSync(path).isFile() && !caches.includes(path))
    .map((path) => ({ name: basename(path, '.json'), path }))
    .filter(({ name }) => NAME_PATTERN.test(name));
};

// 1.3 kept a run in the job's own state: `running`, from `since`. Only the tab that started it could stop its agent, and
// that tab gave up on a run past its timeout plus five minutes; no timeout is longer than the schema's cap. Until then the
// old agent may still act, so the upgrade waits for it; after, the run is lost and folds as idle.
const OLD_RUNNING = 'running';
const GIVEN_UP_MS = (MAX_TIMEOUT_MINUTES + 5) * 60_000;

const wasRunning = (value: unknown): boolean => isRecord(value) && value.state === OLD_RUNNING;

// When the old tab will have given up on a run, or null when it already has (a run with no readable start never ends).
const givenUpAt = (value: unknown): number | null => {
  const since = isRecord(value) && typeof value.since === 'string' ? Date.parse(value.since) : NaN;
  return Number.isFinite(since) && since + GIVEN_UP_MS > Date.now() ? since + GIVEN_UP_MS : null;
};

const asBookState = (value: unknown): ResponsibilityState | null => {
  if (!isRecord(value)) {
    return null;
  }
  const { since: _since, ...rest } = value;
  const state = wasRunning(value) ? { ...rest, state: RUN_STATE.idle, lastLine: LOST_LINE } : rest;
  return isJobState(state) ? state : null;
};

// The jobs an old tab may still be running, with when the last of them is given up.
const stillRunning = (): { names: string[]; until: number } =>
  oldJobFiles().reduce(
    (found, { name, path }) => {
      const state = readJson(path);
      const until = wasRunning(state) && asBookState(state) !== null ? givenUpAt(state) : null;
      return until === null ? found : { names: [...found.names, name], until: Math.max(found.until, until) };
    },
    { names: [] as string[], until: 0 }
  );

// The day's counts carry over only while they are still today's; another day's read as zero anyway.
const todaysCounts = (): DayCounts | null => {
  const day = readJson(OLD_DAY);
  return isRecord(day) && day.day === todayDate() && typeof day.runs === 'number' && typeof day.notifications === 'number'
    ? { day: day.day, runs: day.runs, notifications: day.notifications }
    : null;
};

// An entry the book already holds was written by new code since, so it wins over the old file.
const foldJobs: Step = () => {
  const files = oldJobFiles().map((file) => ({ ...file, state: asBookState(readJson(file.path)) }));
  const folded = files.flatMap(({ name, path, state }) => (state ? [{ name, path, state }] : []));
  const unreadable = files.filter(({ state }) => state === null).map(({ path }) => `${rel(path)}: not a job's state; left in place`);
  const hasDay = existsSync(OLD_DAY);
  if (folded.length === 0 && !hasDay) {
    return { conflicts: unreadable };
  }
  const carried = todaysCounts();
  const { kept, dayMerged } = updateBook((book) => {
    const withJobs = folded.filter(({ name }) => !hasJob(book, name)).reduce((next, { name, state }) => withJob(next, name, state), book);
    const dayMerged = carried !== null && book.day.day !== carried.day;
    return {
      next: dayMerged && carried ? { ...withJobs, day: carried } : withJobs,
      result: {
        kept: folded.filter(({ name, state }) => hasJob(book, name) && !sameJson(jobOf(book, name), state)).map(({ name }) => name),
        dayMerged
      }
    };
  }, BOOK_FILES);
  [...folded.map(({ path }) => path), OLD_DAY].forEach((path) => rmSync(path, { force: true }));
  return {
    merged: [...folded.map(({ path }) => `${rel(path)} → ${rel(BOOK)}`), ...(dayMerged ? [`${rel(OLD_DAY)} → ${rel(BOOK)}`] : [])],
    deleted: hasDay && !dayMerged ? [rel(OLD_DAY)] : [],
    conflicts: [...unreadable, ...kept.map((name) => `jobs.json: ${name} (kept the ledger's copy)`)]
  };
};

// The id comes from the request's own name, so the event a re-run after a crash adds again is dropped as a repeat.
const requestEventId = (path: string): string => `upgrade-${createHash('sha256').update(basename(path)).digest('hex').slice(0, 24)}`;

const requestsToEvents: Step = () => {
  const requests = entriesOf(OLD_REQUESTS).filter((path) => path.endsWith('.json') && statSync(path).isFile());
  const report = combine(
    requests.map((path): Partial<Report> => {
      const request = readJson(path);
      if (!isRecord(request) || typeof request.name !== 'string' || !NAME_PATTERN.test(request.name) || request.verb !== 'run') {
        return { conflicts: [`${rel(path)}: not a Run now request; left in place`] };
      }
      const at = typeof request.at === 'string' && Number.isFinite(Date.parse(request.at)) ? new Date(request.at).toISOString() : new Date().toISOString();
      const event = emitEvent({ v: 1, id: requestEventId(path), kind: 'run', source: 'upgrade', at, job: request.name }, INBOX);
      rmSync(path);
      return { moved: [`${rel(path)} → ${rel(event)}`] };
    })
  );
  removeEmptyDirs(OLD_REQUESTS);
  removeEmptyDirs(OLD_JOBS);
  return report;
};

const fromVersion = (): string => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(STATE, 'version.json'), 'utf-8'));
    return isRecord(parsed) && typeof parsed.templateVersion === 'string' ? parsed.templateVersion : 'init';
  } catch {
    return 'init';
  }
};

const stamp = (now: Date = new Date()): string => {
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
};

// Nothing to move makes no backup, so a run that finds the home migrated leaves no trace.
const backUp = (): string => {
  const sources = [
    ...waitingDecks().flatMap((name) => [join(STATE, name), join(STATE, `${name}${CLAIMED}`), join(LEDGER, name)]),
    join(STATE, 'conversations'),
    ...queuesIn(),
    ...fragmentsIn(),
    join(STATE, 'responsibilities', 'scratch'),
    join(STATE, 'proposals'),
    ...oldJobFiles().map(({ path }) => path),
    ...reviewBackups(),
    OLD_DAY,
    OLD_REQUESTS,
    ...(oldJobFiles().length > 0 || existsSync(OLD_DAY) ? [BOOK] : [])
  ].filter((path) => existsSync(path));
  if (sources.length === 0) {
    return '';
  }
  const backup = join(UPDATES, `${fromVersion()}-to-${VERSION}-${stamp()}`);
  sources.forEach((path) => cpSync(path, join(backup, relative(HOME, path)), { recursive: true }));
  return backup;
};

const STEPS: readonly Step[] = [
  endOldBinding,
  mergeDecks,
  deleteDerived,
  moveCapture,
  moveScratch,
  movePrompts,
  deleteJunk,
  foldJobs,
  requestsToEvents,
  pruneBackups
];

const combine = (parts: readonly Partial<Report>[]): Report =>
  parts.reduce<Report>(
    (report, part) => ({
      merged: [...report.merged, ...(part.merged ?? [])],
      moved: [...report.moved, ...(part.moved ?? [])],
      deleted: [...report.deleted, ...(part.deleted ?? [])],
      pruned: [...report.pruned, ...(part.pruned ?? [])],
      conflicts: [...report.conflicts, ...(part.conflicts ?? [])]
    }),
    EMPTY
  );

const writeLayout = (): void => {
  const path = join(LEDGER, 'layout.json');
  const text = `${JSON.stringify({ layout: LAYOUT }, null, 2)}\n`;
  if (!existsSync(path) || readFileSync(path, 'utf-8') !== text) {
    mkdirSync(LEDGER, { recursive: true });
    writeFileSync(path, text);
  }
};

const modelOf = (text: string): unknown => {
  const parsed = Bun.TOML.parse(text);
  return isRecord(parsed) ? parsed.model : undefined;
};

const switchCodexModel = (): CodexModel => {
  if (!existsSync(CODEX_CONFIG)) {
    return { action: 'no-codex-config' };
  }
  const text = readFileSync(CODEX_CONFIG, 'utf-8');
  const model = modelOf(text);
  if (model !== RETIRED_CODEX_MODEL) {
    return { action: 'kept', model };
  }
  const updated = text.replace(RETIRED_MODEL_LINE, `$1$2${CODEX_MODEL}$2`);
  if (modelOf(updated) !== CODEX_MODEL) {
    throw new Error(
      `${rel(CODEX_CONFIG)} sets model to ${RETIRED_CODEX_MODEL} in a form this script does not rewrite; set model = "${CODEX_MODEL}" by hand and run the upgrade again`
    );
  }
  writeFileSync(CODEX_CONFIG, updated);
  return { action: 'switched', model: CODEX_MODEL };
};

const migrate = (): Report & { backup: string; codexModel: CodexModel } => {
  const refused = refusal();
  if (refused) {
    throw new Error(refused);
  }
  const options = optionsOf();
  const running = stillRunning();
  if (running.names.length > 0) {
    throw new Error(
      `A job is running: ${running.names.join(', ')}. Run the upgrade again once it ends, or after ${new Date(running.until).toISOString()}, when its tab has given up on it.`
    );
  }
  const codexModel = switchCodexModel();
  const run: Run = { options, backup: backUp() };
  const report = STEPS.reduce<Report>((done, step) => combine([done, step(run)]), EMPTY);
  writeLayout();
  return { ...report, codexModel, backup: run.backup ? rel(run.backup) : '' };
};

try {
  const report = migrate();
  const slack = migrateSlackWorkspaces();
  process.stdout.write(JSON.stringify({ ok: true, version: VERSION, home: HOME, ...report, slack }) + '\n');
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stdout.write(JSON.stringify({ ok: false, version: VERSION, error: message }) + '\n');
  process.exit(1);
}
