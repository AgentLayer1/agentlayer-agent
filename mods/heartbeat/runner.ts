import { atom, read, update } from 'claude-code';
import type { AgentInfo, EngineInterface, On, Timer } from 'claude-code';

import { parseEmoji } from '../commands/today';
import { DEFAULT_AGENT_NAME } from '../shared/agent';
import { repeat } from '../shared/repeat';
import { TURN_REASONS } from '../shared/turns';
import { markRunnerTab, placeHere, startBridges, stopBridges, workstationNamed } from '../workstations/registry';
import { runCli } from '../shared/run-cli';
import { foldersNow } from './host';
import {
  DEFAULT_EVERY_MINUTES,
  GUARD_EMPTY,
  LIVE_MS,
  MINUTE_MS,
  TAB_EMPTY,
  agentNameIn,
  bandText,
  clockOf,
  endedIn,
  isLive,
  parseAnswer,
  parseLock,
  parseView,
  type RunnerLock
} from './contract';
import type { Answer, Ended, GuardState, Run, RunnerTab } from '../types';

/**
 * The runner: the one Claude Code tab per home that holds `live/heartbeat/runner.json`, beats it every minute by compare-and-swap,
 * ticks the CLI with what it saw, and spawns the runs the tick hands it. Every decision is the CLI's (`heartbeat tick`);
 * this module only keeps the lock and drives the engine.
 */

// The engine reads an atom only through a handle declared in the file that reads it; heartbeat.tsx names the first.
// Session state outlives a reload of this module; a /clear empties it.
const tab = atom({ plugin: 'agentlayer', key: 'heartbeat' } as const, TAB_EMPTY);
const guard = atom({ plugin: 'agentlayer', key: 'guard' } as const, GUARD_EMPTY);

const ROLE = { none: 'none', runner: 'runner', stoodDown: 'stood-down' } as const;
type Role = (typeof ROLE)[keyof typeof ROLE];

// The pulse restarts once its last beat is this old: one dropped period, and a minute's grace. Past it, the machine slept.
const STALL_MS = 2 * MINUTE_MS;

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
// A tick asked for since the last one began, apart from `nextAt`, which an answer still in flight would overwrite.
let tickAsked = false;
// The book's revision this tab's last answer came from: a view of a later one is another tick's (cron's).
let answeredRevision = 0;
// Set while `/heartbeat off` records the runs and lets the lock go.
let releasing: Promise<void> | undefined;

/** The machine's own time zone, which the home's day follows. */
export const localZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

const runnerPath = (root: string): string => `${root}/.state/live/heartbeat/runner.json`;
const layoutPath = (root: string): string => `${root}/.state/ledger/layout.json`;
const inboxPath = (root: string): string => `${root}/.state/inbox`;
const viewPath = (root: string): string => `${root}/.state/cache/heartbeat.json`;
const promptPath = (root: string): string => `${root}/.state/live/heartbeat/prompt.json`;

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

// The token this process runs by, '' when it has none; after a reload of this module, read back from session state.
async function heldToken($: EngineInterface): Promise<string> {
  return (await keptNow($)).tab.token;
}

/** Puts this process's runner state back into session state after a /clear, and reads it back after a reload. */
export async function restore($: EngineInterface): Promise<void> {
  await keptNow($);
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

// A tab that stops being the runner keeps nothing of its runs: the next runner's tick ends them.
async function setRole($: EngineInterface, next: Role): Promise<void> {
  await changeTab($, (current) =>
    next === ROLE.runner ? { ...current, role: next } : { ...current, role: next, answer: null, pulsedAt: 0, sleptAt: 0, ends: [], handbacks: {} }
  );
  if (next !== ROLE.runner) {
    await changeGuard($, (current) => ({ ...current, lineage: {} }));
  }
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

const lockText = (lock: RunnerLock): string => `${JSON.stringify(lock)}\n`;

async function agentName($: EngineInterface, root: string): Promise<string> {
  return agentNameIn(await $.fs.read(`${root}/IDENTITY.md`).catch(() => ''), DEFAULT_AGENT_NAME);
}

// The runner's tab is titled with the agent's emoji and name, as IDENTITY.md gives them.
async function titleRunnerTab($: EngineInterface, root: string): Promise<void> {
  const identity = await $.fs.read(`${root}/IDENTITY.md`).catch(() => '');
  await markRunnerTab($, `${parseEmoji(identity)} ${agentNameIn(identity, DEFAULT_AGENT_NAME)}`);
}

async function newLock($: EngineInterface, token: string, every: number, now: number, root: string): Promise<RunnerLock> {
  const [sessionId, name, place] = await Promise.all([$.session.id(), agentName($, root), placeHere($)]);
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

// A session killed without exiting never releases its lock, so the refusal says when that one lets go by itself.
function refusal(name: string, lock: RunnerLock, now: number, root: string): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(lock.beatAt)) / 1000));
  const timeZone = localZone();
  const dayOf = (at: string | number): string => new Date(at).toLocaleDateString('en-GB', { timeZone, day: 'numeric', month: 'short' });
  // A runner tab lives for days, so one started before today says which day.
  const started = `${dayOf(lock.since) === dayOf(now) ? '' : `${dayOf(lock.since)} `}${clockOf(lock.since, timeZone)}`;
  const findRunner = workstationNamed(lock.place?.adapter)?.findRunner;
  const find = findRunner ? ` ${findRunner}` : '';
  return [
    `${name}'s runner is another session, *${lock.title}*, started ${started}, last beat ${seconds}s ago.${find}`,
    `To run it here, type /heartbeat off there, then /heartbeat here; a closed session lets go ${LIVE_MS / MINUTE_MS} minutes after its last beat.`,
    dashboardLink(root)
  ].join(' ');
}

// The one line the runner tab prints about itself: the band's line and the dashboard.
async function statusLine($: EngineInterface): Promise<string> {
  const [root, now] = await Promise.all([$.session.root(), $.clock.now()]);
  const view = parseView(await $.fs.read(viewPath(root)).catch(() => ''));
  const every = held?.lock.every ?? DEFAULT_EVERY_MINUTES;
  return `${bandText(view, (await roleOf($)) === ROLE.stoodDown, now, localZone())} · this tab is the runner, every ${every}m · ${dashboardLink(root)}`;
}

async function becomeRunner($: EngineInterface, version: number, lock: RunnerLock, root: string): Promise<void> {
  held = { version, lock };
  nextAt = 0;
  await setRole($, ROLE.runner);
  await restartPulse($);
  void titleRunnerTab($, root);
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
  if (releasing) {
    return 'The heartbeat is still turning off; run /heartbeat again in a moment.';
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
  await becomeRunner($, written.version, lock, root);
  const replaced = found?.lock && !ours ? ` It took over from *${found.lock.title}*, whose beat had stopped.` : '';
  return welcome(name, lock.every, replaced, workstationNamed(lock.place?.adapter)?.welcome, dashboardLink(root));
}

// What a tab that just became the runner says: that it's the home now, what to try here, and how to stop; the sidebar
// only in a workstation that has something to say about it.
const welcome = (name: string, every: number, replaced: string, station: string | undefined, link: string): string =>
  [
    `🏠 **This tab is ${name}'s home now.** It runs ${name}'s heartbeat (checking in every minute, model work at most every ${every}m while you're around) and watches over your other sessions. Come back here any time.${replaced}`,
    'Try: *which session needs me?* · *ask my sessions for a status* · *update my PRs with main* · *what needs me today?*',
    `${station ? `${station} ` : ''}To stop, run /heartbeat off or close this tab. ${link}`
  ].join('\n\n');

// What a tab that stops being the runner lets go of: its timers, its bridges, and its tab's runner title.
function stopRunning($: EngineInterface): void {
  stopBridges();
  void markRunnerTab($, undefined);
  pulseTimer?.cancel();
  pulseTimer = undefined;
  watchdog?.cancel();
  watchdog = undefined;
}

/** Stops the pulse and clears the runner's state; a toast says why when another tab took the lock. */
async function standDown($: EngineInterface, why: string): Promise<void> {
  stopRunning($);
  held = undefined;
  await setRole($, ROLE.stoodDown);
  void $.ui.toast(why);
}

// One beat: the lock rewritten with a fresh time and this conversation's id (a /clear changes it), only while it still
// carries this tab's token.
async function beat($: EngineInterface, root: string, now: number): Promise<boolean> {
  const path = runnerPath(root);
  const token = await heldToken($);
  // Read now, never the version the last write answered: the engine reads a version from the file's times, so it can
  // move with no write. Still this tab's only while the lock carries its token.
  const found = await readLock($, path);
  const current = found?.lock && found.lock.token === token ? { version: found.version, lock: found.lock } : undefined;
  if (!current) {
    await standDown($, `This tab is no longer the heartbeat runner: ${found?.lock ? 'another tab took the lock' : 'its lock was removed'}.`);
    return false;
  }
  const lock = { ...current.lock, beatAt: new Date(now).toISOString(), session: await $.session.id() };
  const written = await $.fs.write(path, lockText(lock), { ifVersion: current.version }).catch(() => null);
  if (written?.isSet) {
    held = { version: written.version, lock };
    return true;
  }
  // A missed write: the version moved, maybe because another tab took the lock in between, so it is read again.
  const after = await readLock($, path);
  if (after?.lock?.token !== token) {
    await standDown($, `This tab is no longer the heartbeat runner: ${after?.lock ? 'another tab took the lock' : 'its lock was removed'}.`);
    return false;
  }
  held = current;
  return true;
}

// Ours while it carries this tab's token and its last beat that landed is as fresh as the CLI requires of a live runner,
// so a tab whose beats stop landing loses its runs' authority when a tick would end them.
async function lockMatches($: EngineInterface, path: string, token: string, now: number): Promise<boolean> {
  const stat = await $.fs.stat(path).catch(() => undefined);
  if (!stat) {
    return false;
  }
  const lock = held && stat.version !== undefined && stat.version === held.version
    ? held.lock
    : parseLock(await $.fs.read(path).catch(() => ''));
  return lock?.token === token && isLive(lock, now);
}

/**
 * Whether the runner lock is still this tab's: its version as this tab last wrote it, else a token that is still ours.
 * The guard asks before every call a run's agent makes, so a replaced or released runner's agents stop at once.
 */
export async function lockIsOurs($: EngineInterface): Promise<boolean> {
  if ((await roleOf($)) !== ROLE.runner) {
    return false;
  }
  const [root, token, now] = await Promise.all([$.session.root(), heldToken($), $.clock.now()]);
  if (!token) {
    return false;
  }
  // A look can land between this tab's own beat and its answer, or on a file being written: a miss looks once more.
  return (await lockMatches($, runnerPath(root), token, now)) || (await lockMatches($, runnerPath(root), token, now));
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

// The tick's answer, with what this tab knows that the tick hasn't taken yet: the agent of a run it attached. The ends
// the tick took leave the list, and so do the sleep it was told of and the report of an agent whose run the answer no
// longer holds.
const afterTick = (current: RunnerTab, answer: Answer, sent: RunnerTab): RunnerTab => {
  const known = current.answer?.runs ?? [];
  const attached = answer.runs.map((run) => {
    const agentId = run.agentId ?? known.find((item) => item.id === run.id)?.agentId;
    return agentId === undefined ? run : { ...run, agentId };
  });
  return {
    ...current,
    answer: { ...answer, runs: attached },
    sleptAt: current.sleptAt === sent.sleptAt ? 0 : current.sleptAt,
    ends: current.ends.filter((item) => !sent.ends.some((ended) => ended.agentId === item.agentId)),
    handbacks: Object.fromEntries(Object.entries(current.handbacks).filter(([agentId]) => attached.some((run) => run.agentId === agentId)))
  };
};

/**
 * One `heartbeat tick` with what this tab saw since the last: its agents, the runs they took, ends, whether the
 * machine slept, and the folders its session sees. Null when the tick failed, or answered for a runner this tab isn't.
 */
async function tickNow($: EngineInterface, now: number, off = false): Promise<Answer | null> {
  // The agents before the ends: an agent that ends in between is sent with its end, never as gone without one.
  const listedFor = (await keptNow($)).tab.answer?.runs ?? [];
  const [agents, folders] = await Promise.all([liveAgents($, listedFor), foldersNow($)]);
  const state = (await keptNow($)).tab;
  const before = state.answer?.runs ?? [];
  const attached = before.flatMap((run) => (run.agentId ? [{ runId: run.id, agentId: run.agentId }] : []));
  const seen = { token: state.token, agents, attached, ended: state.ends, folders, ...(state.sleptAt > 0 ? { slept: true } : {}), ...(off ? { off: true } : {}) };
  const dropped = (run: unknown): void => $.ui.log(`heartbeat: the tick's answer held a run that doesn't read, left out: ${JSON.stringify(run)}`, { to: 'debug' });
  const answer = await runCli($, ['heartbeat', 'tick'], JSON.stringify(seen)).then(
    (stdout) => parseAnswer(stdout, dropped),
    (error: unknown) => {
      $.ui.log(`heartbeat: the tick failed: ${error instanceof Error ? error.message : String(error)}`, { to: 'debug' });
      return null;
    }
  );
  if (!answer) {
    nextAt = now + MINUTE_MS;
    return null;
  }
  answeredRevision = answer.revision;
  // The CLI took nothing this tab saw from a tick it didn't count as the live runner's, so the answer changes nothing
  // here; the next beat finds out whether the lock is still this tab's.
  if (!answer.runner) {
    $.ui.log("heartbeat: the tick didn't count this tab as the live runner; its answer was left unused", { to: 'debug' });
    nextAt = now + MINUTE_MS;
    return null;
  }
  nextAt = Date.parse(answer.nextAt) || now + MINUTE_MS;
  await endDropped($, before, answer.runs);
  await changeTab($, (current) => afterTick(current, answer, state));
  return answer;
}

// The run's agent only: its exact description and type, and, where the engine says who spawned it, this plugin.
const isRunAgent = (plugin: string, run: Run, agent: AgentInfo): boolean =>
  agent.description === `${run.job} · ${run.id}` && agent.type === run.agent.type && (agent.spawnedBy === undefined || agent.spawnedBy === plugin);

async function attachAgent($: EngineInterface, runId: string, agentId: string): Promise<void> {
  await changeTab($, (current) => ({
    ...current,
    answer: current.answer
      ? { ...current.answer, runs: current.answer.runs.map((item) => (item.id === runId ? { ...item, agentId } : item)) }
      : current.answer
  }));
}

/**
 * Places a run's own agent that acts before its spawn's answer attached it: the unattached run of this tab whose
 * description and type it carries. Undefined when no run of this tab's is its.
 */
export async function placeAgent($: EngineInterface, agent: AgentInfo): Promise<Run | undefined> {
  const { tab: state } = await keptNow($);
  const run = (state.answer?.runs ?? []).find(
    (item) => item.runner === state.token && item.agentId === undefined && isRunAgent($.plugin.name, item, agent)
  );
  if (!run) {
    return undefined;
  }
  await attachAgent($, run.id, agent.id);
  return { ...run, agentId: agent.id };
}

// A takeover or a sleep can land between the tick's answer and a spawn, so both are looked at once more right before each.
// After a sleep only a tick that knows of it hands out work. The sleep is judged last, since the lock's read can span one,
// and before standing down, since a lock is stale until the first beat after it.
async function mayStillSpawn($: EngineInterface): Promise<boolean> {
  const isOurs = await lockIsOurs($);
  const [{ tab: state }, now] = await Promise.all([keptNow($), $.clock.now()]);
  if (state.role !== ROLE.runner || state.sleptAt > 0 || isLate(state, now)) {
    return false;
  }
  if (isOurs) {
    return true;
  }
  await standDown($, 'This tab is no longer the heartbeat runner: another tab took the lock.');
  return false;
}

async function spawnAgent($: EngineInterface, run: Run): Promise<string | undefined> {
  if (!run.prompt) {
    return undefined;
  }
  const spec = run.agent.register;
  const registered = spec
    ? await $.agent
        .register({
          name: spec.name,
          description: spec.description,
          prompt: spec.prompt,
          tools: spec.tools,
          ...(spec.model ? { model: spec.model } : {}),
          ...(spec.omitClaudeMd ? { omitClaudeMd: true as const } : {})
        })
        .then(
          () => true,
          () => false
        )
    : true;
  // Ownership is checked last, since the lock can change hands while the registration is awaited.
  if (!registered || !(await mayStillSpawn($))) {
    return undefined;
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
  if (agentId !== undefined) {
    await attachAgent($, run.id, agentId);
  }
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

// Another tick since this tab's own (cron's) can take an event into a job's slot, whose model work only the runner's
// tick starts. The book's revision says which came after, whichever order the view and the answer land in.
async function waitsAfterOtherTick($: EngineInterface, root: string): Promise<boolean> {
  const view = parseView(await $.fs.read(viewPath(root)).catch(() => ''));
  return view !== null && view.waiting.length > 0 && view.revision > answeredRevision;
}

async function tickAndReconcile($: EngineInterface): Promise<void> {
  if ((await roleOf($)) !== ROLE.runner) {
    return;
  }
  const [root, now, { tab: state }] = await Promise.all([$.session.root(), $.clock.now(), keptNow($)]);
  const asked = tickAsked;
  tickAsked = false;
  const news =
    asked ||
    state.sleptAt > 0 ||
    now >= nextAt ||
    state.ends.length > 0 ||
    unacknowledged(state.answer) ||
    (await inboxWaiting($, root)) ||
    (await waitsAfterOtherTick($, root));
  if (news) {
    await tickNow($, now);
  }
  await reconcile($, state.token);
}

// Whether so long passed since the last pulse, however slow the ticks are, that the machine slept.
const isLate = ({ pulsedAt }: RunnerTab, now: number): boolean => pulsedAt > 0 && now - pulsedAt > STALL_MS;

async function beatNow($: EngineInterface): Promise<boolean> {
  if ((await roleOf($)) !== ROLE.runner) {
    return false;
  }
  const [root, now] = await Promise.all([$.session.root(), $.clock.now()]);
  await changeTab($, (current) => ({ ...current, pulsedAt: now, sleptAt: isLate(current, now) ? now : current.sleptAt }));
  return beat($, root, now);
}

// Every pulse moves the watchdog on, so it fires only after two minutes with no pulse: a timer the engine dropped.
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
  pulseTimer = repeat($, MINUTE_MS, async () => {
    lastPulseAt = await $.clock.now();
    await pulse($);
  });
  $.clock.after(0, () => void pulse($));
  startBridges($);
}

/** In the runner's tab, a tick at the next moment rather than when the last answer asked: what it reads just changed. */
export async function tickSoon($: EngineInterface): Promise<void> {
  if ((await roleOf($)) !== ROLE.runner) {
    return;
  }
  tickAsked = true;
  $.clock.after(0, () => void pulse($));
}

/**
 * Restarts a pulse whose timer the engine dropped or a reload of this module stopped. The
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

// The rest of `/heartbeat off`, after the beat and tick in flight: the last tick marks the heartbeat off, and the CLI
// ends every run this tab holds, attached or not; then the lock goes. Its line says how that went.
async function turnOff($: EngineInterface, root: string): Promise<string> {
  const { tab: state } = await keptNow($);
  const agents = (state.answer?.runs ?? []).flatMap((run) => (run.agentId ? [run.agentId] : []));
  await changeTab($, (current) => ({ ...current, role: ROLE.none }));
  await changeGuard($, (current) => endedIn(current, agents));
  const last = await tickNow($, await $.clock.now(), true);
  const removed = await removeLock($);
  await setRole($, ROLE.none);
  const runs = last ? 'its runs were recorded as interrupted' : "its last tick failed, so the next tick records its runs as interrupted";
  const lock = removed ? '' : " The runner lock had changed since this tab's last beat, so it was left in place.";
  return `The heartbeat's runner is off; ${runs}. Cron, if set up, keeps ticking.${lock} ${dashboardLink(root)}`;
}

/**
 * `/heartbeat off`: the tab stops being the runner at once and answers at once, inside its hook's budget; the last
 * tick and the lock's release follow on the pulse's chain, and a toast says how they went.
 */
export async function release($: EngineInterface): Promise<string> {
  if (releasing) {
    return 'The heartbeat is already turning off.';
  }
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
  stopRunning($);
  const before = kept;
  if (before) {
    kept = { ...before, tab: { ...before.tab, role: ROLE.none } };
  }
  const done = Promise.all([beats, chain])
    .then(() => turnOff($, root))
    .then(
      (said) => void $.ui.toast(said),
      (error: unknown) => $.ui.log(`heartbeat: turning off failed: ${error instanceof Error ? error.message : String(error)}`, { to: 'debug' })
    )
    .finally(() => {
      releasing = undefined;
    });
  releasing = done;
  chain = done;
  return 'Turning off: recording its runs, then releasing the lock.';
}

/** Removes the lock, only while it still carries this tab's token; whether it did. */
export async function removeLock($: EngineInterface): Promise<boolean> {
  const [root, token] = await Promise.all([$.session.root(), heldToken($)]);
  held = undefined;
  // Read now, not the version the last beat answered: a version can move with no write.
  const found = await readLock($, runnerPath(root));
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

// When the operator last sent a prompt in the runner's tab, for the tick to count as use.
async function notePrompt($: EngineInterface): Promise<void> {
  if ((await roleOf($)) !== ROLE.runner) {
    return;
  }
  const [root, now] = await Promise.all([$.session.root(), $.clock.now()]);
  await $.fs.write(promptPath(root), `${JSON.stringify({ at: new Date(now).toISOString() })}\n`).catch(() => null);
}

/** The runner's own hooks: the report a run hands back, the operator's prompts, and a run's end. */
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

  // The operator working only in the runner's tab is still around: the tick counts their own prompts there, typed or sent
  // through Remote Control, as it counts the other sessions' beats. Never a notification, a peer's message or a plugin's.
  // Recorded beside the prompt, never ahead of it.
  on('prompt.submit', { origin: { kind: 'composer' } }, ($, e, next) => {
    notePrompt($).catch(() => undefined);
    return next(e);
  }).catch(($, e, next) => next(e));
  on('prompt.submit', { origin: { kind: 'bridge' } }, ($, e, next) => {
    notePrompt($).catch(() => undefined);
    return next(e);
  }).catch(($, e, next) => next(e));

  on('turn.complete', { reason: TURN_REASONS }, async ($, e, next) => {
    const runs = (await keptNow($)).tab.answer?.runs ?? [];
    // The tick records the end at once, so the screens show it without waiting for the minute.
    if (e.agentId !== undefined && runs.some((run) => run.agentId === e.agentId)) {
      await noteEnd($, e.agentId, e.reason, e.answer ?? '');
      await tickSoon($);
    }
    await ensurePulse($);
    return next(e);
  }).catch(($, e, next) => next(e));
}
