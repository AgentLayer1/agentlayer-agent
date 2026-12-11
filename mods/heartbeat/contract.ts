// Pure: what the runner tab reads from the CLI and the home (the tick's answer, the view, the runner lock), mirrored
// from src/heartbeat/{tick,view}.ts and src/responsibilities/rules.ts, since a mod can't import Node code.
// src/contracts/mods.test.ts holds these parsers to the CLI's own output.

import type { AgentDef, Answer, GuardState, Policy, Run, RunKind, RunnerTab, Shell } from '../types';

export const MINUTE_MS = 60_000;
/** A runner whose beat is older than this is gone, as the CLI's `LIVE_MS` says. */
export const LIVE_MS = 3 * MINUTE_MS;
/** A heartbeat whose last tick is older than this has stopped, as the CLI's `TICK_STALE_MS` says. */
export const TICK_STALE_MS = 7 * MINUTE_MS;
/**
 * The interval when none is set: inside the prompt cache's hour, so a wake reads the cache. The CLI reads it from here.
 */
export const DEFAULT_EVERY_MINUTES = 55;

/**
 * The word a cmux sidebar button ends the command it types with. A command found at the end of a prompt runs only with
 * it, so prose that happens to end in one reaches the model; a command typed on its own takes it and ignores it.
 */
export const SIDEBAR_MARK = '--from=cmux';

export const SHELL = { none: 'none', declared: 'declared', engine: 'engine' } as const satisfies Record<string, Shell>;

export interface RunnerPlace {
  cmux?: { surfaceId: string; workspaceId: string };
}

/** `live/runner.json`, which only the runner tab's mod writes. */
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

/** As much of `cache/heartbeat.json` as the band draws. */
interface BandView {
  tickedAt: string;
  offAt?: string;
  runner: { beatAt: string } | null;
  running: Running[];
  next: Next[];
  needsYou: number;
}

const HEALTH = { live: 'live', stopped: 'stopped', off: 'off', noRunner: 'no-runner' } as const;
type Health = (typeof HEALTH)[keyof typeof HEALTH];

/**
 * The heartbeat's health, by the CLI's own rule (`healthOf` in src/heartbeat/health.ts, which a mod can't import):
 * src/contracts/mods.test.ts holds the two equal.
 */
export const healthOf = (view: { tickedAt: string; offAt?: string; runner: { beatAt: string } | null } | null, now: number): Health => {
  if (!view?.tickedAt || view.offAt) {
    return HEALTH.off;
  }
  if (!(now - Date.parse(view.tickedAt) <= TICK_STALE_MS)) {
    return HEALTH.stopped;
  }
  return view.runner && now - Date.parse(view.runner.beatAt) <= LIVE_MS ? HEALTH.live : HEALTH.noRunner;
};

/**
 * A live heartbeat's words, shared by the band and the cmux sidebar: what runs and for how long, else idle, then what
 * comes next, its time as `clock` writes it.
 */
export const liveWords = (running: readonly Running[], next: readonly Next[], now: number, clock: (iso: string) => string): string[] => {
  const [first] = next;
  return [
    ...(running.length ? running.map((run) => `${run.job} running ${Math.max(0, Math.floor((now - Date.parse(run.startedAt)) / MINUTE_MS))}m`) : ['idle']),
    ...(first ? [`next ${first.job} ${clock(first.at)}`] : [])
  ];
};

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

const fieldsOf = (value: unknown): Fields => (isFields(value) ? value : {});

const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

const textsOf = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? value.filter((item) => typeof item === 'string') : undefined;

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
  const proposesAs = textOf(data.proposesAs);
  if (!tools || !commands || !writes || !grants || !worktrees || !shell || typeof data.answersDialogs !== 'boolean') {
    return null;
  }
  if (data.privateNames !== undefined && !privateNames) {
    return null;
  }
  return {
    tools,
    shell,
    commands,
    writes,
    grants,
    worktrees,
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
export const RUN_KINDS: readonly RunKind[] = ['agent', 'tasks', 'scout', 'card', 'brain'];

const kindOf = (value: unknown): RunKind | undefined => RUN_KINDS.find((kind) => kind === value);

const parseRun = (value: unknown): Run | null => {
  const data = fieldsOf(value);
  const kind = kindOf(data.kind);
  const [id, job, trigger, startedAt, deadlineAt, runner, agentId, prompt] = [
    data.id,
    data.job,
    data.trigger,
    data.startedAt,
    data.deadlineAt,
    data.runner,
    data.agentId,
    data.prompt
  ].map(textOf);
  const agent = fieldsOf(data.agent);
  const type = textOf(agent.type);
  const register = agent.register === undefined ? undefined : parseAgentDef(agent.register);
  const policy = parsePolicy(data.policy);
  if (!id || !job || !kind || !trigger || !startedAt || !deadlineAt || !runner || !type || !policy || register === null) {
    return null;
  }
  return {
    id,
    job,
    kind,
    trigger,
    startedAt,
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
  return { runner: data.runner, runs, nextAt: data.nextAt };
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
  const beatAt = textOf(fieldsOf(data.runner).beatAt);
  const offAt = textOf(data.offAt);
  return {
    tickedAt: data.tickedAt,
    ...(offAt ? { offAt } : {}),
    runner: beatAt ? { beatAt } : null,
    running,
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
  | { kind: 'now' }
  | { kind: 'scout' }
  | { kind: 'job'; verb: JobVerb; job: string }
  | { kind: 'unknown'; why: string };

const jobVerbOf = (word: string): JobVerb | undefined => JOB_VERBS.find((verb) => verb === word);

/** What `/heartbeat <args>` asks for: the runner (with an interval), off, now, scout, or a job run, paused or resumed. */
export const parseAsk = (args: string): HeartbeatAsk => {
  const text = args.trim();
  if (text === 'off' || text === 'now' || text === 'scout') {
    return { kind: text };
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

const clockOf = (iso: string, timeZone: string): string =>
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
  return ['💓 Heartbeat', ...liveWords(view.running, view.next, now, (iso) => clockOf(iso, timeZone)), `${view.needsYou} for you`].join(' · ');
};
