// Pure: what the runner tab reads from the CLI and the home (the tick's answer, the view, the runner lock), mirrored
// from src/heartbeat/{tick,view}.ts and src/responsibilities/rules.ts, since a mod can't import Node code.
// src/contracts/mods.test.ts holds these parsers to the CLI's own output.

import type { AgentDef, Answer, Policy, Run, Shell } from '../types';

export const MINUTE_MS = 60_000;
/** A runner whose beat is older than this is gone, as the CLI's `LIVE_MS` says. */
export const LIVE_MS = 3 * MINUTE_MS;
/**
 * The interval when none is set: inside the prompt cache's hour, so a wake reads the cache. The CLI reads it from here.
 */
export const DEFAULT_EVERY_MINUTES = 55;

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

/** As much of `cache/heartbeat.json` as the band draws. */
export interface BandView {
  tickedAt: string;
  running: { job: string; startedAt: string }[];
  next: { job: string; at: string }[];
  needsYou: number;
}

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

const parseRun = (value: unknown): Run | null => {
  const data = fieldsOf(value);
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
  if (!id || !job || !trigger || !startedAt || !deadlineAt || !runner || !type || !policy || register === null) {
    return null;
  }
  return {
    id,
    job,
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

/** The tick's answer read from its stdout, or null when it isn't one; a run that doesn't read is left out. */
export const parseAnswer = (stdout: string): Answer | null => {
  const data = parseJson(stdout.trim().split('\n').at(-1) ?? '');
  if (!isFields(data) || typeof data.runner !== 'boolean' || !Array.isArray(data.runs) || typeof data.nextAt !== 'string') {
    return null;
  }
  return {
    runner: data.runner,
    runs: data.runs.map(parseRun).filter((run): run is Run => run !== null),
    nextAt: data.nextAt
  };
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
  return { tickedAt: data.tickedAt, running, next, needsYou: Array.isArray(jobs['needs-you']) ? jobs['needs-you'].length : 0 };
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

export const JOB_VERBS = ['run', 'pause', 'resume'] as const;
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

const minutesSince = (iso: string, now: number): number => Math.max(0, Math.floor((now - Date.parse(iso)) / MINUTE_MS));

/** The band's one line, before its link: what runs, what's next, what waits on the operator, or why it can't say. */
export const bandText = (view: BandView | null, stoodDown: boolean, now: number, timeZone: string): string => {
  if (stoodDown) {
    return '💔 Heartbeat · this tab stood down: another tab holds the runner, or the lock was lost';
  }
  if (!view) {
    return '💓 Heartbeat · waiting for the first tick';
  }
  if (now - Date.parse(view.tickedAt) > LIVE_MS) {
    return `💔 Heartbeat · stopped at ${clockOf(view.tickedAt, timeZone)}`;
  }
  const running = view.running.map((run) => `${run.job} running ${minutesSince(run.startedAt, now)}m`);
  const [next] = view.next;
  return [
    '💓 Heartbeat',
    ...(running.length ? running : ['idle']),
    ...(next ? [`next ${next.job} ${clockOf(next.at, timeZone)}`] : []),
    `${view.needsYou} for you`
  ].join(' · ');
};
