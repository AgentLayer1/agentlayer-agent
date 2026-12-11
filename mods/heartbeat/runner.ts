import { atom, read, update } from 'claude-code';
import type { AgentInfo, EngineInterface, On, Timer } from 'claude-code';

import { DEFAULT_AGENT_NAME } from '../shared/agent';
import { TURN_REASONS } from '../shared/turns';
import { runCli, workspacesNow } from './clock';
import {
  DEFAULT_EVERY_MINUTES,
  GUARD_EMPTY,
  MINUTE_MS,
  TAB_EMPTY,
  agentNameIn,
  bandText,
  endedIn,
  isLive,
  parseAnswer,
  parseLock,
  parseView,
  type RunnerLock
} from './contract';
import type { Answer, Ended, GuardState, Run, RunnerTab, Worktree } from '../types';

/**
 * The runner: the one Claude Code tab per home that holds `live/runner.json`, beats it every minute by compare-and-swap,
 * ticks the CLI with what it saw, and spawns the runs the tick hands it. Every decision is the CLI's (`heartbeat tick`);
 * this module only keeps the lock and drives the engine.
 */

// The engine reads an atom only through a handle declared in the file that reads it; heartbeat.tsx names the first.
// Session state outlives a reload of this module; a /clear empties it.
const tab = atom({ plugin: 'agentlayer', key: 'heartbeat' } as const, TAB_EMPTY);
const guard = atom({ plugin: 'agentlayer', key: 'guard' } as const, GUARD_EMPTY);

const ROLE = { none: 'none', runner: 'runner', stoodDown: 'stood-down' } as const;
type Role = (typeof ROLE)[keyof typeof ROLE];

// The pulse restarts once its last beat is this old: one dropped period, and a minute's grace.
const STALL_MS = 2 * MINUTE_MS;
const OFF_LINE = 'error: the heartbeat was turned off';
const OFF_REASON = 'off';

interface Kept {
  tab: RunnerTab;
  guard: GuardState;
}

interface Held {
  version: number;
  lock: RunnerLock;
}

// The process's own copy of both atoms. A /clear empties session state and keeps this; a reload of this module drops
// this and keeps session state; so each restores the other.
let kept: Kept | undefined;
let held: Held | undefined;
let pulseTimer: Timer | undefined;
let watchdog: Timer | undefined;
let lastPulseAt = 0;
let beats: Promise<boolean> = Promise.resolve(false);
let chain: Promise<void> = Promise.resolve();
let tickQueued = false;
// When the next tick is due; 0 ticks at the next pulse.
let nextAt = 0;
let ticks = 0;
// Agents the guard couldn't place, each with the tick count when it first asked.
let missed: ReadonlyMap<string, number> = new Map();

/** The machine's own time zone, which the home's day follows. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const runnerPath = (root: string): string => `${root}/.state/live/runner.json`;
const layoutPath = (root: string): string => `${root}/.state/ledger/layout.json`;
const inboxPath = (root: string): string => `${root}/.state/inbox`;
const viewPath = (root: string): string => `${root}/.state/cache/heartbeat.json`;

/** Where the operator sees the heartbeat: the dashboard's Heartbeats page. */
export const dashboardLink = (root: string): string => `file://${root.split('/').map(encodeURIComponent).join('/')}/dashboard.html#heartbeats`;

async function keptNow($: EngineInterface): Promise<Kept> {
  const stored: RunnerTab = { ...TAB_EMPTY, ...(await read($, tab)) };
  const current = kept;
  if (current === undefined) {
    const loaded = { tab: stored, guard: { ...GUARD_EMPTY, ...(await read($, guard)) } };
    kept = kept ?? loaded;
    return kept;
  }
  // A /clear or a /resume handed this process another conversation's state: put this process's own back.
  if (stored.token !== current.tab.token) {
    await Promise.all([update($, tab, () => (kept ?? current).tab), update($, guard, () => (kept ?? current).guard)]);
  }
  return kept ?? current;
}

async function changeTab($: EngineInterface, change: (current: RunnerTab) => RunnerTab): Promise<RunnerTab> {
  const base = await keptNow($);
  const now = kept ?? base;
  const next = change(now.tab);
  kept = { ...now, tab: next };
  await update($, tab, () => kept?.tab ?? next);
  return next;
}

async function changeGuard($: EngineInterface, change: (current: GuardState) => GuardState): Promise<GuardState> {
  const base = await keptNow($);
  const now = kept ?? base;
  const next = change(now.guard);
  kept = { ...now, guard: next };
  await update($, guard, () => kept?.guard ?? next);
  return next;
}

/** The token this process runs by, '' when it has none; after a reload of this module, read back from session state. */
export async function heldToken($: EngineInterface): Promise<string> {
  return (await keptNow($)).tab.token;
}

async function ownToken($: EngineInterface): Promise<string> {
  const token = await heldToken($);
  if (token) {
    return token;
  }
  const [sessionId, now] = await Promise.all([$.session.id(), $.clock.now()]);
  const made = `${sessionId}@${now.toString(36)}`;
  return (await changeTab($, (current) => (current.token ? current : { ...current, token: made }))).token;
}

async function setRole($: EngineInterface, next: Role): Promise<void> {
  await changeTab($, (current) => ({ ...current, role: next, ...(next === ROLE.runner ? {} : { answer: null }) }));
}

/** What this tab is now: the runner, stood down, or neither. */
export async function roleOf($: EngineInterface): Promise<Role> {
  return (await keptNow($)).tab.role;
}

async function readLock($: EngineInterface, path: string): Promise<{ version: number; lock: RunnerLock | null } | null> {
  const stat = await $.fs.stat(path).catch(() => undefined);
  if (!stat) {
    return null;
  }
  const text = await $.fs.read(path).catch(() => '');
  return { version: stat.version ?? 0, lock: parseLock(text) };
}

async function ownLock($: EngineInterface, path: string, token: string): Promise<Held | undefined> {
  const found = await readLock($, path);
  return found?.lock && found.lock.token === token ? { version: found.version, lock: found.lock } : undefined;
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

// The one line the runner tab prints about itself: the band's line and the dashboard.
async function statusLine($: EngineInterface): Promise<string> {
  const [root, now] = await Promise.all([$.session.root(), $.clock.now()]);
  const view = parseView(await $.fs.read(viewPath(root)).catch(() => ''));
  const every = held?.lock.every ?? DEFAULT_EVERY_MINUTES;
  return `${bandText(view, (await roleOf($)) === ROLE.stoodDown, now, localZone())} · this tab is the runner, every ${every}m · ${dashboardLink(root)}`;
}

async function becomeRunner($: EngineInterface, version: number, lock: RunnerLock): Promise<void> {
  held = { version, lock };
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

function stopTimers(): void {
  pulseTimer?.cancel();
  pulseTimer = undefined;
  watchdog?.cancel();
  watchdog = undefined;
}

/** Stops the pulse and clears the runner's state; a toast says why when another tab took the lock. */
async function standDown($: EngineInterface, why: string): Promise<void> {
  stopTimers();
  held = undefined;
  await setRole($, ROLE.stoodDown);
  void $.ui.toast(why);
}

// One beat: the lock rewritten with a fresh time and this conversation's id (a /clear changes it), only while it still
// stands at the version this tab last wrote.
async function beat($: EngineInterface, root: string, now: number): Promise<boolean> {
  const path = runnerPath(root);
  const token = await heldToken($);
  const current = held ?? (await ownLock($, path, token));
  if (!current) {
    await standDown($, 'This tab is no longer the heartbeat runner: another tab holds the lock, or it was removed.');
    return false;
  }
  const lock = { ...current.lock, beatAt: new Date(now).toISOString(), session: await $.session.id() };
  const written = await $.fs.write(path, lockText(lock), { ifVersion: current.version }).catch(() => null);
  if (written === null) {
    // Nothing was written, so the lock stands as this tab last saw it; the next beat tries again.
    held = current;
    return true;
  }
  if (written.isSet) {
    held = { version: written.version, lock };
    return true;
  }
  // The lock moved since this tab's last write: still this tab's only while it carries this tab's token.
  const moved = await ownLock($, path, token);
  if (!moved) {
    await standDown($, 'This tab is no longer the heartbeat runner: another tab took the lock.');
    return false;
  }
  held = moved;
  return true;
}

async function lockMatches($: EngineInterface, path: string, token: string): Promise<boolean> {
  const stat = await $.fs.stat(path).catch(() => undefined);
  if (!stat) {
    return false;
  }
  if (held && stat.version !== undefined && stat.version === held.version) {
    return true;
  }
  return parseLock(await $.fs.read(path).catch(() => ''))?.token === token;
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
  if (!token) {
    return false;
  }
  // A look can land between this tab's own beat and its answer, or on a file being written: a miss looks once more.
  return (await lockMatches($, runnerPath(root), token)) || (await lockMatches($, runnerPath(root), token));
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
    await changeGuard($, (current) => endedIn(current, gone));
  }
}

const withTrees = (run: Run, trees: readonly Worktree[]): Run => {
  const paths = trees.filter((tree) => tree.agentId === run.agentId && !run.policy.worktrees.includes(tree.path)).map((tree) => tree.path);
  return paths.length ? { ...run, policy: { ...run.policy, worktrees: [...run.policy.worktrees, ...paths] } } : run;
};

// The tick's answer, with what this tab knows that the tick hasn't taken yet: the agent of a run it attached, and a
// worktree a run made that its policy doesn't hold yet. The ends the tick took leave the list.
const afterTick = (current: RunnerTab, answer: Answer, sent: readonly Ended[]): RunnerTab => {
  const known = current.answer?.runs ?? [];
  const attached = answer.runs.map((run) => {
    const agentId = run.agentId ?? known.find((item) => item.id === run.id)?.agentId;
    return agentId === undefined ? run : { ...run, agentId };
  });
  const worktrees = current.worktrees.filter((tree) =>
    attached.some((run) => run.agentId === tree.agentId && !run.policy.worktrees.includes(tree.path))
  );
  return {
    ...current,
    answer: { ...answer, runs: attached.map((run) => withTrees(run, worktrees)) },
    ends: current.ends.filter((item) => !sent.some((ended) => ended.agentId === item.agentId)),
    worktrees
  };
};

/** One `heartbeat tick` with what this tab saw since the last: its agents, the runs they took, ends and worktrees. */
async function tickNow($: EngineInterface, now: number, off = false): Promise<Answer | null> {
  const state = (await keptNow($)).tab;
  const before = state.answer?.runs ?? [];
  const attached = before.flatMap((run) => (run.agentId ? [{ runId: run.id, agentId: run.agentId }] : []));
  const [agents, workspaces] = await Promise.all([liveAgents($, before), workspacesNow($)]);
  const seen = { token: state.token, agents, attached, ended: state.ends, worktrees: state.worktrees, workspaces, ...(off ? { off: true } : {}) };
  const dropped = (run: unknown): void => $.ui.log(`heartbeat: the tick's answer held a run that doesn't read, left out: ${JSON.stringify(run)}`, { to: 'debug' });
  const answer = await runCli($, ['heartbeat', 'tick'], JSON.stringify(seen)).then(
    (stdout) => parseAnswer(stdout, dropped),
    () => null
  );
  if (!answer) {
    nextAt = now + MINUTE_MS;
    return null;
  }
  ticks += 1;
  nextAt = Date.parse(answer.nextAt) || now + MINUTE_MS;
  await endDropped($, before, answer.runs);
  await changeTab($, (current) => afterTick(current, answer, state.ends));
  return answer;
}

// The run's agent only: its exact description and type, and, where the engine says who spawned it, this plugin.
const isRunAgent = (plugin: string, run: Run, agent: AgentInfo): boolean =>
  agent.description === `${run.job} · ${run.id}` && agent.type === run.agent.type && (agent.spawnedBy === undefined || agent.spawnedBy === plugin);

// A takeover can land between the tick's answer and a spawn, so the lock is looked at once more right before each.
async function mayStillSpawn($: EngineInterface): Promise<boolean> {
  if ((await roleOf($)) !== ROLE.runner) {
    return false;
  }
  if (await lockIsOurs($)) {
    return true;
  }
  await standDown($, 'This tab is no longer the heartbeat runner: another tab took the lock.');
  return false;
}

async function spawnAgent($: EngineInterface, run: Run): Promise<string | undefined> {
  if (!run.prompt || !(await mayStillSpawn($))) {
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
  const started = await $.agent
    .spawn({ prompt: run.prompt, subagentType: run.agent.type, description: `${run.job} · ${run.id}` })
    .catch((error: unknown) => ({ deny: error instanceof Error ? error.message : String(error), agentId: undefined }));
  if (started.deny !== undefined) {
    return undefined;
  }
  return started.agentId ?? (await $.agent.list().catch(() => [])).find((agent) => isRunAgent($.plugin.name, run, agent))?.id;
}

// A run whose agent is already listed (a spawn before a reload) is attached, not spawned again.
async function startRun($: EngineInterface, run: Run): Promise<void> {
  const listed = await $.agent.list().catch(() => []);
  const agentId = listed.find((agent) => isRunAgent($.plugin.name, run, agent))?.id ?? (await spawnAgent($, run));
  if (agentId === undefined) {
    return;
  }
  await changeTab($, (current) => ({
    ...current,
    answer: current.answer
      ? { ...current.answer, runs: current.answer.runs.map((item) => (item.id === run.id ? { ...item, agentId } : item)) }
      : current.answer
  }));
}

/** Spawns each run the answer handed this tab that has no agent yet, one at a time. */
async function reconcile($: EngineInterface, token: string): Promise<void> {
  const runs = (await keptNow($)).tab.answer?.runs ?? [];
  const waiting = runs.filter((run) => run.runner === token && !run.agentId);
  await waiting.reduce((done, run) => done.then(() => startRun($, run)), Promise.resolve());
}

// A run attached here that the tick hasn't taken yet: the tick drops a run's brief once an agent took it.
const unacknowledged = (answer: Answer | null): boolean =>
  (answer?.runs ?? []).some((run) => run.agentId !== undefined && run.prompt !== undefined);

async function tickAndReconcile($: EngineInterface): Promise<void> {
  if ((await roleOf($)) !== ROLE.runner) {
    return;
  }
  const [root, now, { tab: state }] = await Promise.all([$.session.root(), $.clock.now(), keptNow($)]);
  const news =
    now >= nextAt || state.ends.length > 0 || state.worktrees.length > 0 || unacknowledged(state.answer) || (await inboxWaiting($, root));
  if (news) {
    await tickNow($, now);
  }
  await reconcile($, state.token);
  await changeTab($, (current) => ({ ...current, pulsedAt: now }));
}

async function beatNow($: EngineInterface): Promise<boolean> {
  if ((await roleOf($)) !== ROLE.runner) {
    return false;
  }
  const [root, now] = await Promise.all([$.session.root(), $.clock.now()]);
  return beat($, root, now);
}

// Every pulse moves the watchdog on, so it fires only after two minutes with no pulse: an interval the engine dropped.
function armWatchdog($: EngineInterface): void {
  watchdog?.cancel();
  watchdog = $.clock.after(STALL_MS, () => void ensurePulse($));
}

/**
 * One pulse: the beat at once, so a slow tick never holds it back, then, after the pulse before, a tick when there is
 * news and reconcile.
 */
export function pulse($: EngineInterface): Promise<void> {
  beats = beats.then(() => beatNow($)).catch(() => false);
  const beaten = beats;
  armWatchdog($);
  if (!tickQueued) {
    tickQueued = true;
    chain = chain
      .then(async () => {
        tickQueued = false;
        if (await beaten) {
          await tickAndReconcile($);
        }
      })
      .catch(() => undefined);
  }
  return chain;
}

async function restartPulse($: EngineInterface): Promise<void> {
  const now = await $.clock.now();
  if (kept?.tab.role !== ROLE.runner) {
    return;
  }
  pulseTimer?.cancel();
  lastPulseAt = now;
  pulseTimer = $.clock.every(MINUTE_MS, async () => {
    lastPulseAt = await $.clock.now();
    await pulse($);
  });
  $.clock.after(0, () => void pulse($));
}

/**
 * Restarts an interval the engine dropped (a refused period ends one silently) or a reload of this module stopped. The
 * pulse's own clock calls it two minutes after the last pulse, and so do the band's render and the mod's hooks.
 */
export async function ensurePulse($: EngineInterface): Promise<void> {
  if ((await roleOf($)) !== ROLE.runner) {
    return;
  }
  if (pulseTimer && (await $.clock.now()) - lastPulseAt < STALL_MS) {
    return;
  }
  await restartPulse($);
}

/**
 * `/heartbeat off`: one last tick records every run this tab holds as ended by the operator and marks the heartbeat
 * off, then the lock is removed, and a tick with no runner ends any run that last tick handed out before an agent took it.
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
  // No longer the runner before anything awaits, so no render or hook restarts the pulse while the lock is let go; the
  // token still carries the last tick.
  stopTimers();
  const before = kept;
  if (before) {
    kept = { ...before, tab: { ...before.tab, role: ROLE.none } };
  }
  await Promise.all([beats, chain]);
  const { tab: state } = await keptNow($);
  const agents = (state.answer?.runs ?? []).flatMap((run) => (run.agentId ? [run.agentId] : []));
  await changeTab($, (current) => ({
    ...current,
    role: ROLE.none,
    ends: [
      ...current.ends,
      ...agents.filter((agentId) => !current.ends.some((item) => item.agentId === agentId)).map((agentId) => ({ agentId, reason: OFF_REASON, answer: OFF_LINE }))
    ]
  }));
  await changeGuard($, (current) => endedIn(current, agents));
  const last = await tickNow($, await $.clock.now(), true);
  const removed = await removeLock($);
  if (last?.runs.length) {
    await runCli($, ['heartbeat', 'tick'], '').catch(() => '');
  }
  await changeTab($, (current) => ({ ...current, answer: null, ends: [], handbacks: {}, worktrees: [] }));
  const runs = last ? 'its runs were recorded as stopped' : "its last tick failed, so the next tick records its runs as lost";
  const lock = removed ? '' : " The runner lock had changed since this tab's last beat, so it was left in place.";
  return `The heartbeat's runner is off; ${runs}. Cron, if set up, keeps ticking.${lock} ${dashboardLink(root)}`;
}

/** Removes the lock, only while it still stands at the version this tab last wrote; whether it did. */
export async function removeLock($: EngineInterface): Promise<boolean> {
  const [root, token] = await Promise.all([$.session.root(), heldToken($)]);
  const found = held ?? (await readLock($, runnerPath(root)));
  held = undefined;
  if (!found || found.lock?.token !== token) {
    return false;
  }
  const removed = await $.fs.remove(runnerPath(root), { ifVersion: found.version }).catch(() => null);
  return removed?.isDeleted === true;
}

/** The runs the tick handed this tab that an agent has taken. */
export async function placedRuns($: EngineInterface): Promise<Run[]> {
  return ((await keptNow($)).tab.answer?.runs ?? []).filter((run) => run.agentId !== undefined);
}

/** What the guard remembers: each agent a run started, and the agents of runs that ended. */
export async function guardState($: EngineInterface): Promise<GuardState> {
  return (await keptNow($)).guard;
}

/** An agent a run started, at any depth, held from now on to the run whose agent is `owner`. */
export async function rememberLineage($: EngineInterface, child: string, owner: string): Promise<void> {
  await changeGuard($, (current) => ({ ...current, lineage: { ...current.lineage, [child]: owner } }));
}

/** An agent whose run has ended, refused everything from now on. */
export async function rememberEnded($: EngineInterface, agentId: string): Promise<void> {
  await changeGuard($, (current) => endedIn(current, [agentId]));
}

/** A worktree a run made: the run may write in it at once, and each tick carries it until the run's policy holds it. */
export async function noteWorktree($: EngineInterface, agentId: string, path: string): Promise<void> {
  await changeTab($, (current) => {
    const worktrees = [...current.worktrees, { agentId, path }];
    return {
      ...current,
      worktrees,
      answer: current.answer ? { ...current.answer, runs: current.answer.runs.map((run) => withTrees(run, worktrees)) } : current.answer
    };
  });
}

/**
 * For a heartbeat agent no run explains: true while a tick may still bring its run back (the next pulse ticks at
 * once), false once a tick since the guard first asked came and didn't.
 */
export function tickBringsBack(agentId: string): boolean {
  const asked = missed.get(agentId);
  if (asked !== undefined && ticks > asked) {
    return false;
  }
  if (asked === undefined) {
    missed = new Map([...missed, [agentId, ticks]]);
  }
  nextAt = 0;
  return true;
}

/** Records an agent's end for the next tick, once, with the report it handed back. */
async function noteEnd($: EngineInterface, agentId: string, reason: string, answer: string): Promise<void> {
  const { guard: remembered, tab: state } = await keptNow($);
  if (remembered.ended.includes(agentId) || state.ends.some((item) => item.agentId === agentId)) {
    return;
  }
  await changeTab($, (current) =>
    current.ends.some((item) => item.agentId === agentId)
      ? current
      : {
          ...current,
          ends: [...current.ends, { agentId, reason, answer: reason === 'answer' ? current.handbacks[agentId] || answer : `The run stopped (${reason}).` }],
          handbacks: Object.fromEntries(Object.entries(current.handbacks).filter(([id]) => id !== agentId))
        }
  );
  await changeGuard($, (current) => endedIn(current, [agentId]));
}

/** The runner's own hooks: the report a run hands back, and its end. */
export function registerRunner(on: On): void {
  on('tool.call', { tool: /^SubagentHandback$/ }, async ($, e, next) => {
    const result = await next(e);
    const message = 'message' in e && typeof e.message === 'string' ? e.message : '';
    const runs = (await keptNow($)).tab.answer?.runs ?? [];
    const agentId = e.agentId;
    if (message && agentId !== undefined && runs.some((run) => run.agentId === agentId)) {
      await changeTab($, (current) => ({ ...current, handbacks: { ...current.handbacks, [agentId]: message } }));
    }
    return result;
  }).catch(($, e, next) => next(e));

  on('turn.complete', { reason: TURN_REASONS }, async ($, e, next) => {
    const runs = (await keptNow($)).tab.answer?.runs ?? [];
    if (e.agentId !== undefined && runs.some((run) => run.agentId === e.agentId)) {
      await noteEnd($, e.agentId, e.reason, e.answer ?? '');
    }
    await ensurePulse($);
    return next(e);
  }).catch(($, e, next) => next(e));
}
