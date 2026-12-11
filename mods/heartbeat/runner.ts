import { atom, read, update } from 'claude-code';
import type { EngineInterface, On } from 'claude-code';

import { DEFAULT_AGENT_NAME } from '../shared/agent';
import { TURN_REASONS } from '../shared/turns';
import { runCli, workspacesNow } from './clock';
import {
  DEFAULT_EVERY_MINUTES,
  MINUTE_MS,
  agentNameIn,
  bandText,
  isLive,
  parseAnswer,
  parseLock,
  parseView,
  type RunnerLock
} from './contract';
import type { Answer, Run } from '../types';

/**
 * The runner: the one Claude Code tab per home that holds `live/runner.json`, beats it every minute by compare-and-swap,
 * ticks the CLI with what it saw, and spawns the runs the tick hands it. Every decision is the CLI's (`heartbeat tick`);
 * this module only keeps the lock and drives the engine.
 */

// The engine reads an atom only through a handle declared in the file that reads it; guard.ts and heartbeat.tsx name
// these same atoms. Session state outlives a reload of this module; a /clear empties it.
const tab = atom({ plugin: 'agentlayer', key: 'heartbeat' } as const, { token: '', role: 'none', answer: null, pulsedAt: 0 });
const guard = atom({ plugin: 'agentlayer', key: 'guard' } as const, { lineage: {}, ended: [] });

const ROLE = { none: 'none', runner: 'runner', stoodDown: 'stood-down' } as const;
type Role = (typeof ROLE)[keyof typeof ROLE];

// The pulse restarts once its last beat is this old: one dropped period, and a minute's grace.
const STALL_MS = 2 * MINUTE_MS;
const ENDED_KEPT = 50;
const OFF_LINE = 'error: the heartbeat was turned off';
const OFF_REASON = 'off';

interface Ended {
  agentId: string;
  reason: string;
  answer: string;
}

interface Attached {
  runId: string;
  agentId: string;
}

interface Worktree {
  agentId: string;
  path: string;
}

// The process holds the token and the lock, so a /clear (which empties session state) keeps this tab the runner; the
// token is copied into session state, so a reload of this module finds it again.
let processToken = '';
let role: Role = ROLE.none;
let held: { version: number; lock: RunnerLock } | undefined;
let pulseTimer: { cancel: () => void } | undefined;
let lastPulseAt = 0;
let chain: Promise<void> = Promise.resolve();
let spawning: ReadonlySet<string> = new Set();
let pendingEnds: readonly Ended[] = [];
let pendingAttached: readonly Attached[] = [];
let pendingWorktrees: readonly Worktree[] = [];
let guardMissed = false;
let firstPulse = true;
let nextAt = 0;
let handbacks: ReadonlyMap<string, string> = new Map();

/** The machine's own time zone, which the home's day follows. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const runnerPath = (root: string): string => `${root}/.state/live/runner.json`;
const layoutPath = (root: string): string => `${root}/.state/ledger/layout.json`;
const inboxPath = (root: string): string => `${root}/.state/inbox`;
const viewPath = (root: string): string => `${root}/.state/cache/heartbeat.json`;

/** Where the operator sees the heartbeat: the dashboard's Heartbeats page. */
export const dashboardLink = (root: string): string => `file://${root}/dashboard.html#heartbeats`;

/** A guard that couldn't place an agent asks the next pulse to tick at once, so the answer brings its run back. */
export function markGuardMissed(): void {
  guardMissed = true;
}

/** A worktree a run made, handed to the next tick so the run may keep working in it. */
export function noteWorktree(agentId: string, path: string): void {
  pendingWorktrees = [...pendingWorktrees, { agentId, path }];
}

/** The token this process runs by, from the module, else from session state after a reload; '' when it has none. */
export async function heldToken($: EngineInterface): Promise<string> {
  const { token } = await read($, tab);
  if (token) {
    processToken = token;
    return token;
  }
  if (processToken) {
    const kept = processToken;
    await update($, tab, (current) => ({ ...current, token: kept, role }));
  }
  return processToken;
}

async function ownToken($: EngineInterface): Promise<string> {
  const token = await heldToken($);
  if (token) {
    return token;
  }
  const [sessionId, now] = await Promise.all([$.session.id(), $.clock.now()]);
  processToken = `${sessionId}@${now.toString(36)}`;
  const made = processToken;
  await update($, tab, (current) => ({ ...current, token: made }));
  return made;
}

async function setRole($: EngineInterface, next: Role): Promise<void> {
  role = next;
  await update($, tab, (current) => ({ ...current, role: next, ...(next === ROLE.runner ? {} : { answer: null }) }));
}

/** What this tab is now: the runner, stood down, or neither; a reload of this module reads it back from session state. */
export async function roleOf($: EngineInterface): Promise<Role> {
  if (role !== ROLE.none) {
    return role;
  }
  const kept = (await read($, tab)).role;
  role = kept === ROLE.runner || kept === ROLE.stoodDown ? kept : ROLE.none;
  return role;
}

interface Found {
  version: number;
  lock: RunnerLock | null;
}

async function readLock($: EngineInterface, path: string): Promise<Found | null> {
  const stat = await $.fs.stat(path).catch(() => undefined);
  if (!stat) {
    return null;
  }
  const text = await $.fs.read(path).catch(() => '');
  return { version: stat.version ?? 0, lock: parseLock(text) };
}

const lockText = (lock: RunnerLock): string => `${JSON.stringify(lock)}\n`;

async function agentName($: EngineInterface, root: string): Promise<string> {
  return agentNameIn(await $.fs.read(`${root}/IDENTITY.md`).catch(() => ''), DEFAULT_AGENT_NAME);
}

async function placeNow($: EngineInterface): Promise<RunnerLock['place']> {
  const [surfaceId, workspaceId] = await Promise.all([$.env.get('CMUX_SURFACE_ID'), $.env.get('CMUX_WORKSPACE_ID')]);
  return surfaceId && workspaceId ? { cmux: { surfaceId, workspaceId } } : undefined;
}

async function newLock($: EngineInterface, token: string, every: number, now: number, root: string): Promise<RunnerLock> {
  const [sessionId, name, place] = await Promise.all([$.session.id(), agentName($, root), placeNow($)]);
  const at = new Date(now).toISOString();
  return {
    token,
    session: sessionId,
    title: `${name} · ${sessionId.slice(0, 8)}`,
    since: at,
    beatAt: at,
    every,
    ...(place ? { place } : {})
  };
}

function refusal(name: string, lock: RunnerLock, now: number, root: string): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(lock.beatAt)) / 1000));
  return `${name}'s runner is *${lock.title}*, last beat ${seconds}s ago. Stop it there with /heartbeat off. ${dashboardLink(root)}`;
}

/** The one line the runner tab prints about itself: the band's line and the dashboard. */
export async function statusLine($: EngineInterface): Promise<string> {
  const [root, now] = await Promise.all([$.session.root(), $.clock.now()]);
  const view = parseView(await $.fs.read(viewPath(root)).catch(() => ''));
  const every = held?.lock.every ?? DEFAULT_EVERY_MINUTES;
  return `${bandText(view, (await roleOf($)) === ROLE.stoodDown, now, localZone())} · this tab is the runner, every ${every}m · ${dashboardLink(root)}`;
}

async function becomeRunner($: EngineInterface, version: number, lock: RunnerLock): Promise<void> {
  held = { version, lock };
  firstPulse = true;
  nextAt = 0;
  await setRole($, ROLE.runner);
  await restartPulse($);
}

/**
 * `/heartbeat` and `/heartbeat <15m|2h>`: takes the lock when it is free or stale (one tab alone wins a race), adopts
 * it when it is this tab's, refuses when another live tab holds it, and changes the interval when one is given.
 */
export async function acquire($: EngineInterface, every: number | undefined): Promise<string> {
  const [root, now] = await Promise.all([$.session.root(), $.clock.now()]);
  if (!(await $.fs.exists(layoutPath(root)).catch(() => false))) {
    return `This home's state is on the old layout; run /${$.plugin.name}:upgrade first.`;
  }
  const [token, name] = await Promise.all([ownToken($), agentName($, root)]);
  const path = runnerPath(root);
  const found = await readLock($, path);
  const ours = found?.lock?.token === token;
  const live = found?.lock ? isLive(found.lock, now) : false;
  if (found?.lock && live && !ours) {
    return refusal(name, found.lock, now, root);
  }
  if (found && ours && found.lock && every === undefined && (await roleOf($)) === ROLE.runner) {
    held = { version: found.version, lock: found.lock };
    await ensurePulse($);
    return statusLine($);
  }
  const base = ours && found?.lock ? found.lock : await newLock($, token, every ?? DEFAULT_EVERY_MINUTES, now, root);
  const lock = { ...base, beatAt: new Date(now).toISOString(), every: every ?? base.every };
  const written = await $.fs.write(path, lockText(lock), { ifVersion: found?.version ?? 0 }).catch(() => null);
  if (!written?.isSet) {
    const winner = await readLock($, path);
    return winner?.lock ? refusal(name, winner.lock, now, root) : "The runner lock couldn't be taken; try /heartbeat again.";
  }
  await becomeRunner($, written.version, lock);
  const replaced = found?.lock && !ours ? ` It took over from *${found.lock.title}*, whose beat had stopped.` : '';
  return `This tab is ${name}'s heartbeat runner now: it ticks every minute and starts model work at most every ${lock.every}m while you're around.${replaced} ${dashboardLink(root)}`;
}

/** Stops the pulse and clears the runner's state; a toast says why when another tab took the lock. */
async function standDown($: EngineInterface, why: string): Promise<void> {
  pulseTimer?.cancel();
  pulseTimer = undefined;
  held = undefined;
  await setRole($, ROLE.stoodDown);
  void $.ui.toast(why);
}

// One beat: the lock rewritten with a fresh time, only while it still stands at the version this tab last wrote.
async function beat($: EngineInterface, root: string, now: number): Promise<boolean> {
  const path = runnerPath(root);
  const token = await heldToken($);
  const current = held ?? (await readLock($, path).then((found) => (found?.lock?.token === token && found.lock ? { version: found.version, lock: found.lock } : undefined)));
  if (!current) {
    await standDown($, 'This tab is no longer the heartbeat runner: another tab holds the lock, or it was removed.');
    return false;
  }
  const lock = { ...current.lock, beatAt: new Date(now).toISOString() };
  const written = await $.fs.write(path, lockText(lock), { ifVersion: current.version }).catch(() => null);
  if (written === null) {
    held = current;
    return true;
  }
  if (!written.isSet) {
    await standDown($, 'This tab is no longer the heartbeat runner: another tab took the lock.');
    return false;
  }
  held = { version: written.version, lock };
  return true;
}

/**
 * Whether the runner lock is still this tab's: its version as this tab last wrote it, else a token that is still ours.
 * The guard asks before every call a run's agent makes, so a replaced or released runner's agents stop at once.
 */
export async function lockIsOurs($: EngineInterface): Promise<boolean> {
  if ((await roleOf($)) !== ROLE.runner) {
    return false;
  }
  const [root, token] = await Promise.all([$.session.root(), heldToken($)]);
  const stat = await $.fs.stat(runnerPath(root)).catch(() => undefined);
  if (!stat || !token) {
    return false;
  }
  if (held && stat.version !== undefined && stat.version === held.version) {
    return true;
  }
  return parseLock(await $.fs.read(runnerPath(root)).catch(() => ''))?.token === token;
}

async function inboxWaiting($: EngineInterface, root: string): Promise<boolean> {
  const entries = await $.fs.list(inboxPath(root)).catch(() => []);
  return entries.some((entry) => entry.kind === 'file' && entry.name.endsWith('.json'));
}

const GONE: readonly string[] = ['completed', 'failed', 'killed'];

async function liveAgents($: EngineInterface, runs: readonly Run[]): Promise<string[]> {
  const listed = await $.agent.list().catch(() => null);
  return listed === null
    ? runs.flatMap((run) => (run.agentId ? [run.agentId] : []))
    : listed.filter((agent) => !GONE.includes(agent.status)).map((agent) => agent.id);
}

// The agents of runs the answer no longer holds have ended, and so has every agent they started.
async function endDropped($: EngineInterface, before: readonly Run[], after: readonly Run[]): Promise<void> {
  const gone = before.flatMap((run) => (run.agentId && !after.some((item) => item.id === run.id) ? [run.agentId] : []));
  if (gone.length) {
    await update($, guard, (current) => endedIn(current, gone));
  }
}

const endedIn = (current: { lineage: Record<string, string>; ended: string[] }, agents: readonly string[]) => ({
  lineage: Object.fromEntries(Object.entries(current.lineage).filter(([, owner]) => !agents.includes(owner))),
  ended: [
    ...new Set([...agents, ...Object.entries(current.lineage).filter(([, owner]) => agents.includes(owner)).map(([id]) => id), ...current.ended])
  ].slice(0, ENDED_KEPT)
});

/** One `heartbeat tick` with what this tab saw since the last; what it handed over is dropped once the tick took it. */
async function tickNow($: EngineInterface, now: number): Promise<Answer | null> {
  const sent = { ended: pendingEnds, attached: pendingAttached, worktrees: pendingWorktrees };
  const before = (await read($, tab)).answer?.runs ?? [];
  const [token, agents, workspaces] = await Promise.all([heldToken($), liveAgents($, before), workspacesNow($)]);
  const seen = { token, agents, attached: sent.attached, ended: sent.ended, worktrees: sent.worktrees, workspaces };
  const answer = await runCli($, ['heartbeat', 'tick'], JSON.stringify(seen)).then(parseAnswer, () => null);
  if (!answer) {
    nextAt = now + MINUTE_MS;
    return null;
  }
  firstPulse = false;
  guardMissed = false;
  pendingEnds = pendingEnds.filter((item) => !sent.ended.includes(item));
  pendingAttached = pendingAttached.filter((item) => !sent.attached.includes(item));
  pendingWorktrees = pendingWorktrees.filter((item) => !sent.worktrees.includes(item));
  nextAt = Date.parse(answer.nextAt) || now + MINUTE_MS;
  await endDropped($, before, answer.runs);
  await update($, tab, (current) => ({ ...current, answer }));
  return answer;
}

async function spawnAgent($: EngineInterface, run: Run): Promise<string | undefined> {
  if (!run.prompt) {
    return undefined;
  }
  const spec = run.agent.register;
  if (spec) {
    await $.agent
      .register({
        name: spec.name,
        description: spec.description,
        prompt: spec.prompt,
        tools: spec.tools,
        ...(spec.model ? { model: spec.model } : {}),
        ...(spec.omitClaudeMd ? { omitClaudeMd: true as const } : {})
      })
      .catch(() => undefined);
  }
  const description = `${run.job} · ${run.id}`;
  const started = await $.agent
    .spawn({ prompt: run.prompt, subagentType: run.agent.type, description })
    .catch((error: unknown) => ({ deny: error instanceof Error ? error.message : String(error), agentId: undefined }));
  if (started.deny !== undefined) {
    return undefined;
  }
  return started.agentId ?? (await $.agent.list().catch(() => [])).find((agent) => agent.description === description)?.id;
}

// A run whose agent is already listed (a spawn before a reload, an answer that hasn't caught up) is attached, not spawned again.
async function startRun($: EngineInterface, run: Run): Promise<void> {
  spawning = new Set([...spawning, run.id]);
  try {
    const listed = await $.agent.list().catch(() => []);
    const agentId = listed.find((agent) => agent.description.includes(run.id))?.id ?? (await spawnAgent($, run));
    if (agentId === undefined) {
      return;
    }
    pendingAttached = [...pendingAttached, { runId: run.id, agentId }];
    await update($, tab, (current) => ({
      ...current,
      answer: current.answer
        ? { ...current.answer, runs: current.answer.runs.map((item) => (item.id === run.id ? { ...item, agentId } : item)) }
        : current.answer
    }));
  } finally {
    spawning = new Set([...spawning].filter((id) => id !== run.id));
  }
}

/** Spawns each run the answer handed this tab that has no agent yet, one at a time. */
async function reconcile($: EngineInterface, token: string): Promise<void> {
  const runs = (await read($, tab)).answer?.runs ?? [];
  const waiting = runs.filter((run) => run.runner === token && !run.agentId && !spawning.has(run.id));
  await waiting.reduce((done, run) => done.then(() => startRun($, run)), Promise.resolve());
}

async function pulseOnce($: EngineInterface): Promise<void> {
  if ((await roleOf($)) !== ROLE.runner) {
    return;
  }
  const [root, now, token] = await Promise.all([$.session.root(), $.clock.now(), heldToken($)]);
  if (!(await beat($, root, now))) {
    return;
  }
  const news =
    firstPulse ||
    guardMissed ||
    pendingEnds.length > 0 ||
    pendingAttached.length > 0 ||
    pendingWorktrees.length > 0 ||
    now >= nextAt ||
    (await inboxWaiting($, root));
  if (news) {
    await tickNow($, now);
  }
  await reconcile($, token);
  await update($, tab, (current) => ({ ...current, pulsedAt: now }));
}

/** One pulse, after the one before it: beat, tick when there is news, reconcile. */
export function pulse($: EngineInterface): Promise<void> {
  chain = chain.then(() => pulseOnce($)).catch(() => undefined);
  return chain;
}

async function restartPulse($: EngineInterface): Promise<void> {
  pulseTimer?.cancel();
  lastPulseAt = await $.clock.now();
  pulseTimer = $.clock.every(MINUTE_MS, async () => {
    lastPulseAt = await $.clock.now();
    await pulse($);
  });
  $.clock.after(0, () => void pulse($));
}

/**
 * The pulse's only watchdog: called from the band's render and the mod's hooks, it restarts an interval the engine
 * dropped (a refused period ends one silently) or a reload of this module stopped.
 */
export async function ensurePulse($: EngineInterface): Promise<void> {
  if ((await roleOf($)) !== ROLE.runner) {
    return;
  }
  if (pulseTimer && (await $.clock.now()) - lastPulseAt <= STALL_MS) {
    return;
  }
  await restartPulse($);
}

/**
 * `/heartbeat off`: one last tick records every run this tab holds as ended by the operator, then the lock is removed,
 * and a tick with no runner ends any run that last tick handed out before an agent took it.
 */
export async function release($: EngineInterface): Promise<string> {
  const root = await $.session.root();
  if ((await roleOf($)) !== ROLE.runner) {
    const found = await readLock($, runnerPath(root));
    const now = await $.clock.now();
    return found?.lock && isLive(found.lock, now)
      ? `This tab isn't the runner; ${refusal(await agentName($, root), found.lock, now, root)}`
      : 'No runner is holding the heartbeat.';
  }
  pulseTimer?.cancel();
  pulseTimer = undefined;
  await chain;
  const runs = (await read($, tab)).answer?.runs ?? [];
  const agents = runs.flatMap((run) => (run.agentId ? [run.agentId] : []));
  pendingEnds = [...pendingEnds, ...agents.filter((agentId) => !pendingEnds.some((item) => item.agentId === agentId)).map((agentId) => ({ agentId, reason: OFF_REASON, answer: OFF_LINE }))];
  await update($, guard, (current) => endedIn(current, agents));
  const last = await tickNow($, await $.clock.now());
  await removeLock($);
  if (last?.runs.length) {
    await runCli($, ['heartbeat', 'tick'], '').catch(() => '');
  }
  await setRole($, ROLE.none);
  return `The heartbeat's runner is off; its runs were recorded as stopped. Cron, if set up, keeps ticking. ${dashboardLink(root)}`;
}

/** Removes the lock, only while it still stands at the version this tab last wrote. */
export async function removeLock($: EngineInterface): Promise<void> {
  const [root, token] = await Promise.all([$.session.root(), heldToken($)]);
  const found = held ?? (await readLock($, runnerPath(root)));
  if (found && found.lock?.token === token) {
    await $.fs.remove(runnerPath(root), { ifVersion: found.version }).catch(() => undefined);
  }
  held = undefined;
}

/** Records an agent's end for the next tick, once, with the report it handed back. */
async function noteEnd($: EngineInterface, agentId: string, reason: string, answer: string): Promise<void> {
  const { ended } = await read($, guard);
  if (ended.includes(agentId) || pendingEnds.some((item) => item.agentId === agentId)) {
    return;
  }
  const said = reason === 'answer' ? handbacks.get(agentId) || answer : `The run stopped (${reason}).`;
  pendingEnds = [...pendingEnds, { agentId, reason, answer: said }];
  handbacks = new Map([...handbacks].filter(([id]) => id !== agentId));
  await update($, guard, (current) => endedIn(current, [agentId]));
}

/** The runner's own hooks: the report a run hands back, and its end. */
export function registerRunner(on: On): void {
  on('tool.call', { tool: /^SubagentHandback$/ }, async ($, e, next) => {
    const result = await next(e);
    const message = 'message' in e && typeof e.message === 'string' ? e.message : '';
    const runs = (await read($, tab)).answer?.runs ?? [];
    if (message && e.agentId !== undefined && runs.some((run) => run.agentId === e.agentId)) {
      handbacks = new Map([...handbacks, [e.agentId, message]]);
    }
    return result;
  }).catch(($, e, next) => next(e));

  on('turn.complete', { reason: TURN_REASONS }, async ($, e, next) => {
    const runs = (await read($, tab)).answer?.runs ?? [];
    if (e.agentId !== undefined && runs.some((run) => run.agentId === e.agentId)) {
      await noteEnd($, e.agentId, e.reason, e.answer ?? '');
    }
    await ensurePulse($);
    return next(e);
  }).catch(($, e, next) => next(e));
}
