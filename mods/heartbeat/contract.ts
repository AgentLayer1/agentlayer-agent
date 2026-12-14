// Pure: what the runner tab reads from the CLI and the home (the tick's answer, the view, the runner lock), mirrored
// from src/heartbeat/{tick,view}.ts and src/responsibilities/rules.ts, since a mod can't import Node code.
// src/contracts/mods.test.ts holds these parsers to the CLI's own output.

import type { AgentDef, Answer, GuardState, Policy, Run, RunKind, RunnerTab, Shell } from '../types';

export const MINUTE_MS = 60_000;
/** How many agents deep a run's lineage is followed through the engine's list, so a cycle there can't hang a hook. */
export const MAX_LINEAGE = 8;
/** The grant that lets a run commit, and merge its PR's base in, inside its own worktrees. */
export const COMMIT_GRANT = 'git-commit-in-worktree';
/**
 * The grants that name the tool they let a run call: a run without the grant is refused the tool. With `COMMIT_GRANT`,
 * every grant `GRANT` in src/responsibilities/schema.ts lets a home give.
 */
export const GRANTED_TOOLS: readonly string[] = ['github_review_draft', 'github_pr_update', 'install_dependencies'];
/** A runner whose beat is older than this is gone: it beats every minute. */
export const LIVE_MS = 3 * MINUTE_MS;
/** The longest the heartbeat goes between ticks: an idle runner ticks only this often, and no cron may run. */
export const TICK_MAX_MS = 5 * MINUTE_MS;
/** A heartbeat whose last tick is older than this has stopped, and the next tick after such a gap is a wake. */
export const TICK_STALE_MS = TICK_MAX_MS + 2 * MINUTE_MS;
/**
 * The interval when none is set: inside the prompt cache's hour, so a wake reads the cache. The CLI reads it from here.
 */
export const DEFAULT_EVERY_MINUTES = 55;

export const SHELL = { none: 'none', declared: 'declared', engine: 'engine' } as const satisfies Record<string, Shell>;

export interface RunnerPlace {
  cmux?: { surfaceId: string; workspaceId: string };
}

/** `live/heartbeat/runner.json`, which only the runner tab's mod writes. */
export interface RunnerLock {
  token: string;
  session: string;
  title: string;
  since: string;
  beatAt: string;
  every: number;
  place?: RunnerPlace;
}

/** The runner tab's session state before anything is written, shared by every file that declares the atom. */
export const TAB_EMPTY: RunnerTab = { token: '', role: 'none', answer: null, pulsedAt: 0, ends: [], handbacks: {}, worktrees: [] };

/** The guard's session state before anything is written, shared by every file that declares the atom. */
export const GUARD_EMPTY: GuardState = { lineage: {}, ended: [] };

const ENDED_KEPT = 50;

/** The guard's state once these agents ended: each, and every agent their runs started, joins `ended`. */
export const endedIn = (current: GuardState, agents: readonly string[]): GuardState => ({
  lineage: Object.fromEntries(Object.entries(current.lineage).filter(([, owner]) => !agents.includes(owner))),
  ended: [
    ...new Set([...agents, ...Object.entries(current.lineage).filter(([, owner]) => agents.includes(owner)).map(([id]) => id), ...current.ended])
  ].slice(0, ENDED_KEPT)
});

interface Running {
  job: string;
  startedAt: string;
}

interface Next {
  job: string;
  at: string;
}

/** As much of `cache/heartbeat.json` as the band draws and the runner reads. */
interface BandView {
  tickedAt: string;
  /** The job book's revision when the view was made; 0 in a view from before revisions. */
  revision: number;
  offAt?: string;
  runner: { beatAt: string; live: boolean } | null;
  running: Running[];
  /** The jobs whose model work waits in its slot. */
  waiting: string[];
  next: Next[];
  needsYou: number;
}

export const HEALTH = { live: 'live', stopped: 'stopped', off: 'off', noRunner: 'no-runner' } as const;
export type Health = (typeof HEALTH)[keyof typeof HEALTH];

/** As much of the view as its health reads. */
export interface HealthInput {
  readonly tickedAt: string;
  /** The runner as the tick that wrote the view found it: `live` while its beat was within `LIVE_MS` of that tick. */
  readonly runner: { readonly live: boolean } | null;
  /** Set only while the last tick was the runner's own before it was turned off on purpose. */
  readonly offAt?: string;
}

/** Whether a run's answer ends on its closing line (`changed: …`); `readOutcome` in src/responsibilities/rules.ts reads the same match. */
export const endsOnOutcome = (answer: string): boolean => outcomeMatch(answer) !== null;

/** An answer's last line that has any text. */
export const lastLine = (answer: string): string =>
  answer.trim().split('\n').map((line) => line.trim()).filter(Boolean).at(-1) ?? '';

/** The closing line's word and what follows it, read past any emphasis around the line; null when it has none. */
export const outcomeMatch = (answer: string): RegExpExecArray | null =>
  /^(quiet|changed|waiting|needs-you|error)\s*:\s*(.+)$/i.exec(lastLine(answer).replace(/^[*_`]+|[*_`]+$/g, ''));

/**
 * The heartbeat's health, the one rule every reader uses: off with no view (or one no tick wrote), or while the last tick
 * was the runner's before a deliberate off; stopped once its last tick is `TICK_STALE_MS` old; no runner while the last
 * tick found no live runner; live otherwise. It reaches nothing outside its body, so the dashboard's page ships its source.
 */
export const healthOf = (view: HealthInput | null, now: Date | number): Health => {
  // TICK_STALE_MS, written here so the function stands alone; a test holds them equal.
  const tickStaleMs = 7 * 60_000;
  if (!view?.tickedAt || view.offAt) {
    return 'off';
  }
  if (!(Number(now) - Date.parse(view.tickedAt) <= tickStaleMs)) {
    return 'stopped';
  }
  return view.runner?.live === true ? 'live' : 'no-runner';
};

/**
 * A live heartbeat's words, shared by the band and the cmux sidebar: what runs and for how long, then what comes next,
 * its time as `clock` writes it; none when nothing runs or is due.
 */
export const liveWords = (running: readonly Running[], next: readonly Next[], now: number, clock: (iso: string) => string): string[] => {
  const [first] = next;
  return [
    ...running.map((run) => `${run.job} running ${Math.max(0, Math.floor((now - Date.parse(run.startedAt)) / MINUTE_MS))}m`),
    ...(first ? [`next ${first.job} ${clock(first.at)}`] : [])
  ];
};

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

const fieldsOf = (value: unknown): Fields => (isFields(value) ? value : {});

const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

const textsOf = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? value.filter((item) => typeof item === 'string') : undefined;

const revisionOf = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const shellOf = (value: unknown): Shell | undefined => Object.values(SHELL).find((shell) => shell === value);

const parsePolicy = (value: unknown): Policy | null => {
  const data = fieldsOf(value);
  const [tools, commands, writes, grants, worktrees] = [data.tools, data.commands, data.writes, data.grants, data.worktrees].map(textsOf);
  const shell = shellOf(data.shell);
  const privateNames = data.privateNames === undefined ? undefined : textsOf(data.privateNames);
  const borrowed = data.borrowed === undefined ? undefined : textsOf(data.borrowed);
  const proposesAs = textOf(data.proposesAs);
  if (!tools || !commands || !writes || !grants || !worktrees || !shell || typeof data.answersDialogs !== 'boolean') {
    return null;
  }
  if ((data.privateNames !== undefined && !privateNames) || (data.borrowed !== undefined && !borrowed)) {
    return null;
  }
  return {
    tools,
    shell,
    commands,
    writes,
    grants,
    worktrees,
    ...(borrowed ? { borrowed } : {}),
    ...(privateNames ? { privateNames } : {}),
    answersDialogs: data.answersDialogs,
    ...(proposesAs ? { proposesAs } : {})
  };
};

const parseAgentDef = (value: unknown): AgentDef | null => {
  const data = fieldsOf(value);
  const [name, description, prompt, model] = [data.name, data.description, data.prompt, data.model].map(textOf);
  const tools = textsOf(data.tools);
  return name && description !== undefined && prompt !== undefined && tools
    ? { name, description, prompt, tools, ...(model ? { model } : {}), ...(data.omitClaudeMd === true ? { omitClaudeMd: true } : {}) }
    : null;
};

/** Every kind of job, as `KINDS` in src/responsibilities/kinds.ts lists them. */
export const RUN_KINDS: readonly RunKind[] = ['agent', 'tasks', 'scout', 'card', 'check', 'brain'];

const kindOf = (value: unknown): RunKind | undefined => RUN_KINDS.find((kind) => kind === value);

// Only the fields the runner and the guard read: a field the mod never reads never costs a run its agent.
const parseRun = (value: unknown): Run | null => {
  const data = fieldsOf(value);
  const kind = kindOf(data.kind);
  const [id, job, deadlineAt, runner, agentId, prompt] = [data.id, data.job, data.deadlineAt, data.runner, data.agentId, data.prompt].map(textOf);
  const agent = fieldsOf(data.agent);
  const type = textOf(agent.type);
  const register = agent.register === undefined ? undefined : parseAgentDef(agent.register);
  const policy = parsePolicy(data.policy);
  if (!id || !job || !kind || !deadlineAt || !runner || !type || !policy || register === null) {
    return null;
  }
  return {
    id,
    job,
    kind,
    deadlineAt,
    runner,
    ...(agentId ? { agentId } : {}),
    agent: register ? { type, register } : { type },
    ...(prompt !== undefined ? { prompt } : {}),
    policy
  };
};

/**
 * The tick's answer read from its stdout, or null when it isn't one; a run that doesn't read is left out and handed to
 * `dropped`.
 */
export const parseAnswer = (stdout: string, dropped: (value: unknown) => void = () => undefined): Answer | null => {
  const data = parseJson(stdout.trim().split('\n').at(-1) ?? '');
  if (!isFields(data) || typeof data.runner !== 'boolean' || !Array.isArray(data.runs) || typeof data.nextAt !== 'string') {
    return null;
  }
  const runs = data.runs.flatMap((value: unknown) => {
    const run = parseRun(value);
    if (!run) {
      dropped(value);
    }
    return run ? [run] : [];
  });
  return { runner: data.runner, runs, nextAt: data.nextAt, revision: revisionOf(data.revision) };
};

const parsePlace = (value: unknown): RunnerPlace | undefined => {
  const cmux = fieldsOf(fieldsOf(value).cmux);
  const [surfaceId, workspaceId] = [textOf(cmux.surfaceId), textOf(cmux.workspaceId)];
  return surfaceId && workspaceId ? { cmux: { surfaceId, workspaceId } } : undefined;
};

/** The runner lock read from its text, or null when it doesn't read as one. */
export const parseLock = (text: string): RunnerLock | null => {
  const data = parseJson(text);
  if (!isFields(data)) {
    return null;
  }
  const [token, session, title, since, beatAt] = [data.token, data.session, data.title, data.since, data.beatAt].map(textOf);
  const place = parsePlace(data.place);
  return token && session !== undefined && title !== undefined && since && beatAt && typeof data.every === 'number'
    ? { token, session, title, since, beatAt, every: data.every, ...(place ? { place } : {}) }
    : null;
};

/** `live/heartbeat/prompt.json`: when the operator last sent a prompt in the runner's tab, which only that tab's mod writes. */
export const parsePromptedAt = (text: string): string | null => {
  const data = parseJson(text);
  const at = isFields(data) ? textOf(data.at) : undefined;
  return at && !Number.isNaN(Date.parse(at)) ? at : null;
};

/** The view as far as the band reads it, or null when it doesn't read. */
export const parseView = (text: string): BandView | null => {
  const data = parseJson(text);
  if (!isFields(data) || data.v !== 1 || typeof data.tickedAt !== 'string' || !Array.isArray(data.running) || !Array.isArray(data.next)) {
    return null;
  }
  const jobs = fieldsOf(data.jobs);
  const running = data.running.flatMap((item) => {
    const [job, startedAt] = [textOf(fieldsOf(item).job), textOf(fieldsOf(item).startedAt)];
    return job && startedAt ? [{ job, startedAt }] : [];
  });
  const next = data.next.flatMap((item) => {
    const [job, at] = [textOf(fieldsOf(item).job), textOf(fieldsOf(item).at)];
    return job && at ? [{ job, at }] : [];
  });
  const runner = fieldsOf(data.runner);
  const beatAt = textOf(runner.beatAt);
  const offAt = textOf(data.offAt);
  return {
    tickedAt: data.tickedAt,
    revision: revisionOf(data.revision),
    ...(offAt ? { offAt } : {}),
    runner: beatAt ? { beatAt, live: runner.live === true } : null,
    running,
    waiting: textsOf(data.waiting) ?? [],
    next,
    needsYou: Array.isArray(jobs['needs-you']) ? jobs['needs-you'].length : 0
  };
};

const DURATION = /^(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/i;
const EVERY_RANGE = { min: 5, max: 24 * 60 } as const;

/** Minutes from `15m`, `15 mins`, `1h` or `90 minutes`, within 5 minutes and a day, as the CLI's `parseEvery` reads them. */
export const parseEvery = (text: string): number | string => {
  const match = DURATION.exec(text.trim());
  if (!match) {
    return `"${text}" isn't a duration like 15m, 15 mins, 1h or 90 minutes.`;
  }
  const amount = Number(match[1]);
  const minutes = /^h/i.test(match[2] ?? '') ? amount * 60 : amount;
  return minutes < EVERY_RANGE.min || minutes > EVERY_RANGE.max ? `Pick an interval between ${EVERY_RANGE.min} minutes and 24 hours.` : minutes;
};

/** Whether a lock's beat is fresh enough that its tab is still there. */
export const isLive = (lock: RunnerLock, now: number): boolean => now - Date.parse(lock.beatAt) <= LIVE_MS;

/** The agent name the home's IDENTITY.md gives, or the fallback. */
export const agentNameIn = (identity: string, fallback: string): string => /\*\*Name:\*\*\s*(.+)/.exec(identity)?.[1]?.trim() || fallback;

const JOB_VERBS = ['run', 'pause', 'resume'] as const;
export type JobVerb = (typeof JOB_VERBS)[number];

export type HeartbeatAsk =
  | { kind: 'acquire'; every?: number }
  | { kind: 'off' }
  | { kind: 'list' }
  | { kind: 'now' }
  | { kind: 'scout' }
  | { kind: 'job'; verb: JobVerb; job: string }
  | { kind: 'unknown'; why: string };

const jobVerbOf = (word: string): JobVerb | undefined => JOB_VERBS.find((verb) => verb === word);

// The words `/heartbeat` takes alone.
const ASK_WORDS = ['off', 'list', 'now', 'scout'] as const;

const askWordOf = (text: string): (typeof ASK_WORDS)[number] | undefined => ASK_WORDS.find((word) => word === text);

/** What `/heartbeat <args>` asks for: the runner (with an interval), off, the list, now, scout, or a job run, paused or resumed. */
export const parseAsk = (args: string): HeartbeatAsk => {
  const text = args.trim();
  const word = askWordOf(text);
  if (word) {
    return { kind: word };
  }
  const [first = '', ...rest] = text.split(/\s+/);
  const verb = jobVerbOf(first);
  if (verb) {
    const job = rest.join(' ');
    return job ? { kind: 'job', verb, job } : { kind: 'unknown', why: `/heartbeat ${verb} takes a job's name.` };
  }
  if (!text) {
    return { kind: 'acquire' };
  }
  const every = parseEvery(text);
  return typeof every === 'number' ? { kind: 'acquire', every } : { kind: 'unknown', why: every };
};

export const clockOf = (iso: string, timeZone: string): string =>
  new Date(iso).toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false });

/** The band's one line, before its link: what runs, what's next, what waits on the operator, or why it can't say. */
export const bandText = (view: BandView | null, stoodDown: boolean, now: number, timeZone: string): string => {
  if (stoodDown) {
    return '💔 Heartbeat · this tab stood down: another tab holds the runner, or the lock was lost · /heartbeat here takes it back once it is free';
  }
  if (!view) {
    return '💓 Heartbeat · waiting for the first tick';
  }
  const health = healthOf(view, now);
  if (health === HEALTH.off) {
    return '💤 Heartbeat · off';
  }
  if (health === HEALTH.stopped) {
    return `💔 Heartbeat · stopped at ${clockOf(view.tickedAt, timeZone)}`;
  }
  if (health === HEALTH.noRunner) {
    return `⏸ Heartbeat · ticking, but no runner has beat${view.runner ? ` since ${clockOf(view.runner.beatAt, timeZone)}` : ''}`;
  }
  return [
    '🏠 Home',
    ...(view.running.length ? [] : ['nothing running']),
    ...liveWords(view.running, view.next, now, (iso) => clockOf(iso, timeZone)),
    `${view.needsYou} for you`
  ].join(' · ');
};
