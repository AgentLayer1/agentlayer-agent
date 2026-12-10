import { atom, read, update } from 'claude-code';
import type { EngineInterface, On } from 'claude-code';

import { expandHome } from '../manuals/repo';
import { HEARTBEAT_FEATURE } from '../shared/catalog';
import { cliArgv, errorText } from '../shared/cli';
import { carriesEmail, carriesPrivateName, privateNames } from '../shared/private-names';
import { TURN_REASONS } from '../shared/turns';
import { clip } from '../tasks/task';
import type { HeartbeatClock, HeartbeatEvent, HeartbeatRun, RunKind } from '../types';
import {
  HEARTBEAT_AGENTS,
  brainRefreshAgent,
  homeLensAgent,
  lookAgent,
  scoutAgent,
  type HeartbeatAgent
} from './agents';
import {
  ENGINE_TOOLS,
  MESSAGE_AT_END,
  MESSAGE_CHOICES,
  MINUTE_MS,
  ago,
  brainRefreshTools,
  clockIn,
  closingLine,
  dayIn,
  decisionInDraft,
  eventView,
  hasBacklog,
  homeLensTools,
  insideRetryWindow,
  isInside,
  isLate,
  leavesMachine,
  lookTools,
  newestStamp,
  nextLook,
  noticeText,
  notesHint,
  notesSent,
  otherTranscripts,
  parseAsk,
  parseBrief,
  parseDecision,
  parseRunBrief,
  parseStatus,
  readsAllowed,
  scoutTools,
  workspaceTitles,
  type Decision,
  type HeartbeatStatus,
  type NotesBrief
} from './beat';

import { note, runCli } from './clock';
import {
  armDue,
  giveUpOnResponsibility,
  guardResponsibility,
  isResponsibilityType,
  registerResponsibilities,
  registerResponsibilityHooks,
  stopDue,
} from './responsibilities';

const USAGE = `Usage: /message <${MESSAGE_CHOICES.join('|')}> <id> [--workspace=<id>]`;
// Inside the engine's short bound on every session.end hook.
const RELEASE_TIMEOUT_MS = 1000;
// TODO(windows): cmux is a macOS app, found only in /Applications.
const CMUX_BIN = '/Applications/cmux.app/Contents/Resources/bin/cmux';
const CMUX_TIMEOUT_MS = 5000;
// A run still going this long after it started is given up on; any report it sends later is still kept out.
const RUN_TIMEOUT_MS: Record<RunKind, number> = { look: 15 * MINUTE_MS, refresh: 45 * MINUTE_MS, scout: 20 * MINUTE_MS };
const RUN_KINDS: readonly RunKind[] = ['look', 'refresh', 'scout'];
const RUN_WORDS: Record<RunKind, string> = { look: 'look', refresh: 'brain refresh', scout: 'scout' };
const OWN_TOOLS_ONLY = 'A heartbeat agent runs its own tools only.';
const NO_EMAIL = "The scout's searches and fetches never carry an email address.";
const NO_PRIVATE_NAME = "The scout's searches and fetches never carry a name from the operator's private folders.";
const SUMMARY_ONLY = "The look's one edit is the tasks summary in projects/TASKS.md.";
const LOOK_READS =
  "The look reads the home, the plugin and its own tool results; a code repo is for the session a proposal starts.";
const HOME_ONLY = 'The brain refresh writes inside the home only.';
const AGENT_REFUSED =
  "Only the heartbeat starts its agents, on a task its code writes; a prompt a model wrote could carry the home's private facts to the web.";
const REPORT_KEPT = "A heartbeat agent's work is in Proposals, the notes and the brain; its report stays out of this conversation.";


// Kept in session state, which outlives a reload of this module, unlike its own variables; a /clear empties it.
const beat = atom({ plugin: 'agentlayer', key: 'heartbeat' } as const, { owner: '' });

// When the band last redrew, set each minute so the countdown stays true between ticks; it costs no model turn.
const redrawn = atom({ plugin: 'agentlayer', key: 'heartbeatRedraw' } as const, 0);

// The wake clock and the band's redraw, armed only in the session that is the home's heartbeat.
let ticker: { cancel: () => void } | undefined;
let redraw: { cancel: () => void } | undefined;
let settling: { cancel: () => void } | undefined;

const stopClocks = (): void => {
  ticker?.cancel();
  redraw?.cancel();
  stopDue();
  ticker = undefined;
  redraw = undefined;
};

// A look overdue by more than this means its clock stopped, not that it is running a little late.
const STALL_MS = 2 * MINUTE_MS;

// macOS runs timers in the brief wakes of a sleeping machine, and a run started in one dies mid-response when the
// machine sleeps again. A wait that ends on time is the sign the machine stayed awake. Re-arming the clocks leaves the
// wait alone, and one left behind by a heartbeat that was given up ends at its tick, which finds the job gone.
const SETTLE_MS = 2 * MINUTE_MS;

function tickOnceSettled($: EngineInterface, from: number): void {
  if (settling) {
    return;
  }
  const dueAt = from + SETTLE_MS;
  settling = $.clock.after(SETTLE_MS, async () => {
    settling = undefined;
    const now = await $.clock.now();
    if (isLate(dueAt, now)) {
      tickOnceSettled($, now);
      return;
    }
    await tick($);
  });
}

// Claude Code ends an interval for good, and says nothing, when one period's dispatch is refused. So the two clocks
// keep each other alive: every look starts the redraw afresh, and every redraw restarts a look clock it finds stopped.
function startLooks($: EngineInterface, everyMinutes: number): void {
  ticker?.cancel();
  ticker = $.clock.every(everyMinutes * MINUTE_MS, () => void tick($));
}

function startRedraw($: EngineInterface): void {
  redraw?.cancel();
  redraw = $.clock.every(MINUTE_MS, () => void onRedraw($));
}

// A redraw that comes late woke with the machine, as the look clock did, and that clock's own tick owns the wake: only a
// redraw on time that still finds the look overdue calls the clock stopped.
async function onRedraw($: EngineInterface): Promise<void> {
  const [last, now] = await Promise.all([read($, redrawn), $.clock.now()]);
  await update($, redrawn, () => now);
  await giveUpOnRuns($);
  await giveUpOnResponsibility($);
  if (last === 0 || now - last <= STALL_MS) {
    await revive($);
  }
}

// A run that outlives its time is no longer waited on; a report it sends later is still kept out.
async function giveUpOnRuns($: EngineInterface): Promise<void> {
  const [{ runs = {} }, now] = await Promise.all([read($, beat), $.clock.now()]);
  const overdue = RUN_KINDS.filter((kind) => {
    const run = runs[kind];
    return run !== undefined && now - run.since >= RUN_TIMEOUT_MS[kind];
  });
  await Promise.all(
    overdue.map(async (kind) => {
      await endRun($, kind, false);
      await note($, { at: now, kind: 'stopped', text: `the ${RUN_WORDS[kind]} didn't finish in ${RUN_TIMEOUT_MS[kind] / MINUTE_MS}m` });
    })
  );
}

// Several callers can find the clock stopped in the same moment; only the first restarts it and looks.
let reviving = false;

async function revive($: EngineInterface): Promise<void> {
  if (reviving) {
    return;
  }
  reviving = true;
  try {
    const { isHeartbeat, nextAt, everyMinutes, zone = 'UTC' } = await read($, beat);
    const now = await $.clock.now();
    if (!isHeartbeat || nextAt === undefined || everyMinutes === undefined || now - nextAt <= STALL_MS) {
      return;
    }
    startLooks($, everyMinutes);
    await update($, beat, (current) => ({ ...current, nextAt: now + everyMinutes * MINUTE_MS }));
    await note($, { at: now, kind: 'stopped', text: `the look due ${clockIn(nextAt, zone)} never came; the clock restarted` });
    await tick($, now - nextAt);
  } finally {
    reviving = false;
  }
}


async function said($: EngineInterface, args: readonly string[]): Promise<string> {
  return runCli($, args).then((stdout) => stdout.trim(), errorText);
}

// The CLI logs its arguments and ignores this one, so how late a look started is on disk after the band's notes are gone.
async function statusOrWhy($: EngineInterface, lateMs = 0): Promise<HeartbeatStatus | string> {
  const late = lateMs > 0 ? [`--late=${Math.round(lateMs / MINUTE_MS)}m`] : [];
  return runCli($, ['heartbeat', 'status', '--json', ...late]).then(
    (stdout) => parseStatus(stdout) ?? "the heartbeat's status didn't read",
    errorText
  );
}

async function readStatus($: EngineInterface): Promise<HeartbeatStatus | null> {
  const status = await statusOrWhy($);
  return typeof status === 'string' ? null : status;
}

// A message is a proposal or a note; the CLI finds which by its id.
async function decide($: EngineInterface, { choice, id, workspace }: Decision): Promise<string> {
  return said($, ['messages', 'decide', choice, id, ...(workspace ? [`--workspace=${workspace}`] : [])]);
}

// A decision's answer in place of the prompt it ended, with the draft typed before it put back in the box.
function dropped($: EngineInterface, text: string, draft: string): { drop: string } {
  if (draft) {
    $.clock.after(0, () => void $.prompt.fill({ text: draft, mode: 'replace' }));
  }
  return { drop: text };
}

// The open workspaces' titles, so a look or a note can name the one its session belongs in; none when cmux can't answer.
async function workspacesNow($: EngineInterface): Promise<string[]> {
  const listed = await $.process.run([CMUX_BIN, 'workspace', 'list'], { timeoutMs: CMUX_TIMEOUT_MS }).catch(() => null);
  return listed?.exitCode === 0 ? workspaceTitles(listed.stdout) : [];
}

const runKindOf = (state: HeartbeatClock, agentId: string | undefined): RunKind | undefined =>
  agentId === undefined
    ? undefined
    : RUN_KINDS.find((kind) => state.runs?.[kind]?.id === agentId);

// A look that never finished read nothing worth remembering, so it forgets its fingerprint and the next tick looks again.
async function endRun($: EngineInterface, kind: RunKind, finished: boolean): Promise<void> {
  await update($, beat, (current) => ({
    ...current,
    runs: Object.fromEntries(Object.entries(current.runs ?? {}).filter(([running]) => running !== kind)),
    ...(kind === 'look' && !finished ? { lastLook: undefined } : {})
  }));
}

// The agent's prompt is the task the CLI wrote, whole: no model chose a word of it. Its id is how every guard below
// knows its loop, so it is recorded before anything else awaits. A spawn answered without an id (the mod test kit's)
// leaves the run known by its description, one per agent type.
async function spawnRun(
  $: EngineInterface,
  kind: RunKind,
  agent: HeartbeatAgent,
  prompt: string,
  names: string[] = []
): Promise<boolean> {
  const since = await $.clock.now();
  const description = HEARTBEAT_AGENTS[agent];
  const started = await $.agent
    .spawn({ prompt, subagentType: `${$.plugin.name}:${agent}`, description })
    .catch((error: unknown) => ({ deny: errorText(error) }));
  if (started.deny === undefined) {
    const id = started.agentId ?? description;
    const run: HeartbeatRun = { id, since, agent, ...(names.length ? { privateNames: names } : {}) };
    await update($, beat, (current) => ({ ...current, runs: { ...current.runs, [kind]: run } }));
    return true;
  }
  const why = started.deny ? `: ${started.deny}` : '';
  await note($, { at: await $.clock.now(), kind: 'stopped', text: `the ${RUN_WORDS[kind]} didn't start${why}` });
  return false;
}

// A look runs in its own agent, on a brief the CLI writes, unless what it would read is what the last look read: then
// it would propose the same, and the tick costs no model call. A look the operator asks for, or one after a brain
// refresh, always runs.
async function look($: EngineInterface, { refreshed = '', force = false } = {}): Promise<void> {
  // Whatever started this look, it is the one a late tick was waiting to make.
  settling?.cancel();
  settling = undefined;
  const { runs = {}, lastLook, zone = 'UTC' } = await read($, beat);
  if (runs.look) {
    return;
  }
  const titles = await workspacesNow($);
  const args = ['heartbeat', 'brief', '--kind=look', `--workspaces=${JSON.stringify(titles)}`];
  const brief = await runCli($, refreshed ? [...args, `--refreshed=${refreshed}`] : args).then(parseRunBrief, () => null);
  const now = await $.clock.now();
  if (!brief) {
    await note($, { at: now, kind: 'skip', text: "the look's brief didn't read" });
    return;
  }
  if (!force && !refreshed && lastLook?.fingerprint === brief.fingerprint) {
    await note($, { at: now, kind: 'skip', text: `nothing changed since the ${clockIn(lastLook.at, zone)} look` });
    return;
  }
  if (await spawnRun($, 'look', 'heartbeat-look', brief.prompt)) {
    await update($, beat, (current) => ({
      ...current,
      lastLook: { fingerprint: brief.fingerprint, at: now, github: brief.github }
    }));
  }
}

// A refresh waits for something to compile: a session saved, feedback written or an inbox item dropped since the last
// compile. One that can't be read holds the refresh, which would fail at the same read.
async function backlogWaiting($: EngineInterface): Promise<boolean> {
  return runCli($, ['compile', 'status']).then(hasBacklog, () => false);
}

// When this process last started a brain refresh, and whether that start was the one retry an unfinished refresh gets:
// a refresh is tried once per window and once more if it never finished, not on every tick.
let refreshTry = { at: 0, isRetry: false };

// A brain refresh runs in its own agent, and the look after it reads the brain it left. Scouting for notes rides on it.
async function refresh($: EngineInterface, now: number, status: HeartbeatStatus): Promise<void> {
  refreshTry = { at: now, isRetry: insideRetryWindow(refreshTry.at, now) };
  const brief = await runCli($, ['heartbeat', 'brief', '--kind=refresh']).then(parseRunBrief, () => null);
  if (!brief) {
    await note($, { at: now, kind: 'stopped', text: "the brain refresh's task didn't read" });
  }
  const started = brief !== null && (await spawnRun($, 'refresh', 'brain-refresh', brief.prompt));
  await scout($, status);
  if (!started) {
    await look($);
  }
}

// Scouting for notes rides on the refresh while the day has room, through the lens the code picks, in the agent the
// brief names: the scout for a web lens, the home lens otherwise.
async function scout($: EngineInterface, status: HeartbeatStatus): Promise<void> {
  if (!status.notes.scout || !status.notes.room || (await read($, beat)).runs?.scout) {
    return;
  }
  const titles = await workspacesNow($);
  const brief = await runCli($, ['notes', 'brief', '--json', `--workspaces=${JSON.stringify(titles)}`]).then(
    parseBrief,
    () => null
  );
  if (!brief) {
    await note($, { at: await $.clock.now(), kind: 'skip', text: "the notes brief didn't read" });
    return;
  }
  await update($, beat, (current) => ({ ...current, notesThisWake: 0 }));
  await sendScout($, brief);
}

// The folders the engine lists in every agent's context: the session's root and the directories it was granted.
async function workingFolders($: EngineInterface): Promise<string[]> {
  const [root, home, settings] = await Promise.all([$.session.root(), $.env.get('HOME'), $.settings.read()]);
  const permissions: unknown = settings.permissions;
  const granted =
    typeof permissions === 'object' && permissions !== null && 'additionalDirectories' in permissions
      ? permissions.additionalDirectories
      : [];
  const listed = (Array.isArray(granted) ? granted : []).filter((entry): entry is string => typeof entry === 'string');
  return [root, ...listed.map((entry) => expandHome(entry, home))];
}

async function sendScout($: EngineInterface, { agent, prompt }: NotesBrief): Promise<void> {
  // Worked out before the spawn, so the scout's first tool check already has them.
  const names = agent === 'scout' ? privateNames(await workingFolders($).catch(() => []), prompt) : [];
  await spawnRun($, 'scout', agent, prompt, names);
}


const refreshedMs = (status: HeartbeatStatus): number => Date.parse(status.refreshedAt) || 0;

const facts = (status: HeartbeatStatus) => ({
  showing: status.proposals.showing,
  target: status.proposals.target,
  refreshedAt: refreshedMs(status)
});

// Everything that marks this tab the heartbeat, so a tick after the operator's own /clear, which empties session state,
// puts it back.
const held = (status: Bound, now: number) => ({
  isHeartbeat: true,
  everyMinutes: status.heartbeat.everyMinutes,
  zone: status.timezone,
  nextAt: now + status.heartbeat.everyMinutes * MINUTE_MS,
  ...facts(status)
});

async function ticked($: EngineInterface, status: Bound, now: number, skipped = ''): Promise<void> {
  await update($, beat, (current) => ({ ...current, ...held(status, now) }));
  if (skipped) {
    await note($, { at: now, kind: 'skip', text: skipped });
  }
}

// The heartbeat is this running process, named by a token it picks once. Session state starts empty after a /clear,
// which is a new conversation, so the process keeps its own copy; session state keeps one through a reload of this module.
let processToken = '';

async function heldToken($: EngineInterface): Promise<string> {
  const { owner } = await read($, beat);
  if (owner) {
    processToken = owner;
    return owner;
  }
  if (processToken) {
    const token = processToken;
    await update($, beat, (current) => ({ ...current, owner: token }));
  }
  return processToken;
}

async function ownerOf($: EngineInterface): Promise<string> {
  const held = await heldToken($);
  if (held) {
    return held;
  }
  const [sessionId, now] = await Promise.all([$.session.id(), $.clock.now()]);
  const token = `${sessionId}@${now.toString(36)}`;
  processToken = token;
  await update($, beat, (current) => ({ ...current, owner: token }));
  return token;
}

type Bound = HeartbeatStatus & { heartbeat: NonNullable<HeartbeatStatus['heartbeat']> };

const isOwner = (status: HeartbeatStatus | null, owner: string): status is Bound =>
  owner !== '' && status?.heartbeat?.owner === owner;

// Enough of a transcript's end to hold its last few entries; the engine reads only whole files, and one can run to
// hundreds of megabytes.
const TAIL_BYTES = 65_536;
const TAIL_TIMEOUT_MS = 5000;

// When a transcript's newest entry was written: its write time alone isn't use, since the engine appends a session's
// title and mode to an idle transcript. A tail it can't read or with no timestamped entry leaves the write time standing.
async function lastTurn($: EngineInterface, path: string, mtimeMs: number): Promise<number> {
  const tail = await $.process
    .run(['/usr/bin/tail', '-c', String(TAIL_BYTES), path], { timeoutMs: TAIL_TIMEOUT_MS })
    .catch(() => null);
  return (tail?.exitCode === 0 ? newestStamp(tail.stdout) : null) ?? mtimeMs;
}

// The last turn in any other session in this home's folder, the heartbeat's own skipped: read from the transcripts
// written within the last interval, the write time standing for the rest; 0 with no other session, and null when the
// engine keeps no transcript to find the folder by. Its agents write under its own folder, never beside it.
async function lastUse($: EngineInterface, everyMinutes: number): Promise<number | null> {
  const [{ transcriptPath }, id, now] = await Promise.all([$.session.info(), $.session.id(), $.clock.now()]);
  const folder = transcriptPath.slice(0, transcriptPath.lastIndexOf('/'));
  const entries = folder ? await $.fs.list(folder).catch(() => null) : null;
  if (!entries) {
    return null;
  }
  const since = now - everyMinutes * MINUTE_MS;
  const turns = await Promise.all(
    otherTranscripts(entries, [id]).map(({ name, mtimeMs }) =>
      mtimeMs >= since ? lastTurn($, `${folder}/${name}`, mtimeMs) : mtimeMs
    )
  );
  return Math.max(0, ...turns);
}

async function tick($: EngineInterface, revivedLateMs = 0): Promise<void> {
  const [{ everyMinutes = 55, nextAt: dueAt }, now] = await Promise.all([read($, beat), $.clock.now()]);
  const lateMs = revivedLateMs || (dueAt !== undefined && isLate(dueAt, now) ? now - dueAt : 0);
  const [status, owner] = await Promise.all([statusOrWhy($, lateMs), heldToken($)]);
  if (typeof status === 'string') {
    // A status that won't read is a skip with its reason, and the next look keeps its interval.
    await update($, beat, (current) => ({ ...current, nextAt: now + everyMinutes * MINUTE_MS }));
    await note($, { at: now, kind: 'skip', text: status });
    return;
  }
  if (!isOwner(status, owner)) {
    // The clock only runs in the session that was the heartbeat, so this session just lost the job.
    if (ticker) {
      void $.ui.toast(
        status.heartbeat
          ? 'Another session took over the heartbeat; this one stopped looking for proposals.'
          : 'The heartbeat was turned off; this session stopped looking for proposals.'
      );
    }
    stopClocks();
    await update($, beat, (current) => ({ ...current, isHeartbeat: false }));
    return;
  }
  startRedraw($);
  const used = await lastUse($, status.heartbeat.everyMinutes);
  // A wake holds the machine awake while its agents run, so an idle home gets none, a refresh included: one due
  // overnight runs at the first look after the operator is back. A home it can't see is treated as in use, since
  // skipping would stop the heartbeat for good.
  if (used !== null && now - used >= status.heartbeat.everyMinutes * MINUTE_MS) {
    await ticked($, status, now, 'home idle');
    return;
  }
  if (lateMs > 0) {
    await ticked($, status, now, 'started late; looking once the machine stays awake');
    tickOnceSettled($, now);
    return;
  }
  const { runs = {} } = await read($, beat);
  if (runs.refresh || runs.look) {
    await ticked($, status, now, `the ${runs.refresh ? 'brain refresh' : 'last look'} is still running`);
    return;
  }
  const lastTryUnfinished = refreshTry.at > refreshedMs(status);
  const mayTry = !insideRetryWindow(refreshTry.at, now) || (lastTryUnfinished && !refreshTry.isRetry);
  await ticked($, status, now);
  if (status.refreshDue && mayTry && (await backlogWaiting($))) {
    await refresh($, now, status);
    return;
  }
  await look($);
}

// Only a process that ran /heartbeat holds a token, so every other session starts without reading its status.
async function arm($: EngineInterface): Promise<Bound | null> {
  const owner = await heldToken($);
  stopClocks();
  if (!owner) {
    return null;
  }
  const status = await readStatus($);
  if (!isOwner(status, owner)) {
    await update($, beat, (current) => ({ ...current, isHeartbeat: false }));
    return null;
  }
  const now = await $.clock.now();
  startLooks($, status.heartbeat.everyMinutes);
  startRedraw($);
  await update($, beat, (current) => ({ ...current, ...held(status, now) }));
  // Responsibilities register and run only in the session that is the heartbeat; a failure leaves the looks running.
  await registerResponsibilities($).catch(() => undefined);
  armDue($, 0);
  return status;
}

async function describe($: EngineInterface): Promise<string> {
  const [status, now, { nextAt }, owner] = await Promise.all([readStatus($), $.clock.now(), read($, beat), heldToken($)]);
  if (!status) {
    return "Couldn't read the heartbeat's status.";
  }
  const showing = `${status.proposals.showing} of ${status.proposals.target} proposals showing`;
  if (!status.heartbeat) {
    return `No heartbeat. ${showing}. /heartbeat makes this session the one.`;
  }
  const mine = isOwner(status, owner);
  const who = mine ? 'This session' : 'Another session';
  const used = await lastUse($, status.heartbeat.everyMinutes);
  const activity = used === null ? "its sessions can't be seen" : used === 0 ? 'no other session yet' : `last activity ${Math.round((now - used) / MINUTE_MS)}m ago`;
  const next = mine && nextAt ? ` Its ${nextLook(nextAt, now, status.timezone)}.` : '';
  return `${who} is the heartbeat, every ${status.heartbeat.everyMinutes}m, skipping a wake when no other session in the home was active in that time (${activity}) and a look when nothing it reads changed. ${showing}.${next}${notesHint($.plugin.name, status.notes)}`;
}

async function heartbeat($: EngineInterface, args: string): Promise<string> {
  const ask = parseAsk(args);
  // A look the operator asks for, or a status check, also finds a look clock that stopped.
  if (ask.kind === 'status' || ask.kind === 'now') {
    await revive($);
  }
  if (ask.kind === 'status') {
    return describe($);
  }
  if (ask.kind === 'now') {
    // The heartbeat's own tab refreshes the brain first when one is due; anywhere else it is a look only.
    const [status, owner, { runs = {} }] = await Promise.all([readStatus($), heldToken($), read($, beat)]);
    if (runs.look || runs.refresh) {
      return `A ${runs.refresh ? 'brain refresh' : 'look'} is already running; the band says when it ends.`;
    }
    if (isOwner(status, owner) && status.refreshDue) {
      const now = await $.clock.now();
      $.clock.after(0, () => void refresh($, now, status));
      return 'Refreshing the brain, then looking for proposals.';
    }
    $.clock.after(0, () => void look($, { force: true }));
    return 'Looking for proposals now.';
  }
  if (ask.kind === 'scout') {
    const [status, owner, { runs = {} }] = await Promise.all([readStatus($), heldToken($), read($, beat)]);
    if (!isOwner(status, owner)) {
      return "Scouting runs in the heartbeat's own tab: run /heartbeat scout there.";
    }
    if (!status.notes.scout) {
      return 'Scouting is off: configure-skills → Notes approves the public facts and turns it on.';
    }
    if (!status.notes.room) {
      return 'No room for notes today.';
    }
    if (runs.scout) {
      return 'A scout is already out; the band says when it ends.';
    }
    $.clock.after(0, () => void scout($, status));
    return "Scouting now, through the lens whose turn it is; the band says how it went.";
  }
  if (ask.kind === 'off') {
    const text = await said($, ['heartbeat', 'off']);
    await arm($);
    return text;
  }
  // A bare /heartbeat in the tab that already is the heartbeat (a menu pick, an argument lost) changes nothing; only an
  // interval rebinds it.
  if (!ask.every) {
    const [status, owner] = await Promise.all([readStatus($), heldToken($)]);
    if (isOwner(status, owner)) {
      return describe($);
    }
  }
  const every = ask.every ? [`--every=${ask.every}`] : [];
  const text = await said($, ['heartbeat', 'bind', `--owner=${await ownerOf($)}`, ...every]);
  const bound = await arm($);
  if (bound) {
    $.clock.after(0, () => void look($, { force: true }));
  }
  return `${text}${bound ? `${notesHint($.plugin.name, bound.notes)} Looking for proposals now.` : ''}`;
}

// A run's end, with what it did, is the band's line; a refresh hands its line to the look after it, and a look's end
// shows what it changed on the dashboard and sidebar.
async function ended($: EngineInterface, kind: RunKind, reason: string, answer: string): Promise<void> {
  const [state, now] = await Promise.all([read($, beat), $.clock.now()]);
  const line = state.runs?.[kind]?.line || closingLine(answer) || 'done';
  const answered = reason === 'answer';
  await endRun($, kind, answered);
  if (kind === 'scout') {
    await note(
      $,
      answered
        ? { at: now, kind: 'notes', text: line, sent: state.notesThisWake ?? 0 }
        : { at: now, kind: 'stopped', text: `the scout stopped (${reason})` }
    );
    return;
  }
  await note($, answered ? { at: now, kind, text: line } : { at: now, kind: 'stopped', text: `the ${RUN_WORDS[kind]} stopped (${reason})` });
  if (kind === 'refresh') {
    $.clock.after(0, () => void look($, answered ? { refreshed: line } : { force: true }));
    return;
  }
  $.clock.after(0, async () => {
    const status = await readStatus($);
    if (status) {
      await update($, beat, (current) => ({ ...current, ...facts(status) }));
    }
    await runCli($, ['dashboard']).catch(() => undefined);
    if (answered) {
      await rememberWhatTheLookLeft($);
    }
    // Asked for with /heartbeat now in another session, where no band shows it.
    if (!state.isHeartbeat) {
      void $.ui.toast(answered ? line : `The look stopped (${reason}).`);
    }
  });
}

// A look that added or retired cards changed what the next one reads, so the next is compared with what this one left,
// not with what it found; one that can't be read is forgotten, and the next tick looks.
async function rememberWhatTheLookLeft($: EngineInterface): Promise<void> {
  const { lastLook } = await read($, beat);
  const reused = lastLook?.github ? [`--github=${lastLook.github}`] : [];
  const left = await runCli($, ['heartbeat', 'brief', '--kind=look', ...reused]).then(parseRunBrief, () => null);
  await update($, beat, (current) => {
    if (!current.lastLook) {
      return current;
    }
    return { ...current, lastLook: left ? { ...current.lastLook, fingerprint: left.fingerprint } : undefined };
  });
}

const isHeartbeatType = ($: EngineInterface, type: string): boolean =>
  Object.keys(HEARTBEAT_AGENTS).some((name) => type === `${$.plugin.name}:${name}`);

// A heartbeat agent's report, and a responsibility's, stays out of the conversation: theirs is in Proposals, the notes,
// the brain, or the responsibility's own reports and state.
const keptOut = ($: EngineInterface, type: string): boolean => isHeartbeatType($, type) || isResponsibilityType($, type);

// Spelled out so the host lists the matcher; `isHeartbeatType` holds it to the registered names.
const HEARTBEAT_TYPE = /:(scout|home-lens|heartbeat-look|brain-refresh)$/;

const toolsOf = (agent: string, plugin: string): string[] => {
  if (agent === 'scout') {
    return scoutTools(plugin);
  }
  if (agent === 'heartbeat-look') {
    return lookTools(plugin);
  }
  return agent === 'brain-refresh' ? brainRefreshTools(plugin) : homeLensTools(plugin);
};

const pathOf = (input: unknown): unknown =>
  typeof input === 'object' && input !== null && 'file_path' in input ? input.file_path : undefined;

export const registerHeartbeat = (on: On): void => {
  registerResponsibilityHooks(on);
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    await Promise.all(HEARTBEAT_FEATURE.commands.map((command) => $.command.register(command)));
    // An agent that couldn't be registered fails to spawn, and the band says so; nothing else depends on it.
    const plugin = $.plugin.name;
    await Promise.all(
      [scoutAgent(plugin), homeLensAgent(plugin), lookAgent(plugin), brainRefreshAgent(plugin)].map((agent) =>
        $.agent.register(agent).catch(() => undefined)
      )
    );
    $.clock.after(0, () => void arm($));
    return next(e);
  });

  // A /clear or a /resume keeps this process, and with it the heartbeat; only leaving it gives the heartbeat up. A crash
  // runs no hook, which is why a later /heartbeat still says it replaced one.
  on('session.end', { reason: ['prompt_input_exit', 'logout', 'other'] }, async ($, e, next) => {
    const owner = await heldToken($);
    if (owner) {
      await $.process
        .run(cliArgv($.plugin.root, ['heartbeat', 'release', `--owner=${owner}`]), {
          cwd: await $.session.root(),
          timeoutMs: RELEASE_TIMEOUT_MS
        })
        .catch(() => undefined);
    }
    return next(e);
  });

  on('command.run', { command: 'message' }, async ($, e) => {
    const decision = parseDecision(e.args);
    return { text: decision ? await decide($, decision) : USAGE };
  });

  on('command.run', { command: 'heartbeat' }, async ($, e) => ({ text: await heartbeat($, e.args) }));

  // A note the session sends lands in its scrollback as a notice the model never reads; the heartbeat's band counts it.
  on('tool.call', { tool: /__note_add$/ }, async ($, e, next) => {
    const result = await next(e);
    const sent = notesSent(result.text ?? '');
    if (sent?.notes.length) {
      await Promise.all(
        sent.notes.map((item) => $.session.append({ message: { type: 'system', content: [{ type: 'text', text: noticeText(item) }] } }))
      );
      const [now, { zone = 'UTC' }] = await Promise.all([$.clock.now(), read($, beat)]);
      await update($, beat, (current) => ({
        ...current,
        notesDay: dayIn(now, zone),
        notesSent: sent.today,
        notesCap: sent.cap,
        notesThisWake: (current.notesThisWake ?? 0) + sent.notes.length
      }));
    }
    return result;
  });

  // No model starts a heartbeat agent. The heartbeat's own spawn never runs this plugin's hooks, so it alone gets past
  // the refusal; hiding the types from the listing only saves a model the try.
  on('agent.spawn', { subagentType: HEARTBEAT_TYPE }, async ($, e, next) =>
    isHeartbeatType($, e.subagentType) ? { deny: AGENT_REFUSED } : next(e)
  ).catch(($, e, next) => (next.called ? next(e) : { deny: AGENT_REFUSED }));

  on('agent.offer', { agent: HEARTBEAT_TYPE }, async ($, e, next) =>
    isHeartbeatType($, e.agent) ? { isOffered: false } : next(e)
  ).catch(($, e, next) => (next.called ? next(e) : { isOffered: false }));

  // A heartbeat agent's report never reaches a conversation, so it starts no turn there: its work is in Proposals, the
  // notes and the brain, and its line is the band's.
  on('agent.report', async ($, e, next) => (keptOut($, e.subagentType) ? { consumed: REPORT_KEPT } : next(e))).catch(
    ($, e, next) => (next.called || !keptOut($, e.subagentType) ? next(e) : { consumed: REPORT_KEPT })
  );

  // A heartbeat agent runs unattended, so its own tools need no one's yes, and anything else is refused behind its tool
  // list. The refresh's shell commands keep the engine's own check, as they had in the tab. A failure here leaves the
  // call to the engine's own check.
  on('tool.check', async ($, e, next) => {
    const responsibility = await guardResponsibility($, e);
    if (responsibility === 'engine') {
      return next(e);
    }
    if (responsibility) {
      return responsibility;
    }
    const state = e.agentId === undefined ? null : await read($, beat);
    const kind = state ? runKindOf(state, e.agentId) : undefined;
    const run = kind ? state?.runs?.[kind] : undefined;
    if (!run) {
      return next(e);
    }
    const tool = String(e.tool);
    if (![...toolsOf(run.agent, $.plugin.name), ...ENGINE_TOOLS].includes(tool)) {
      return { decision: 'deny', reason: OWN_TOOLS_ONLY };
    }
    const outbound = run.agent === 'scout' && leavesMachine($.plugin.name, tool);
    if (outbound && carriesEmail(e.input)) {
      return { decision: 'deny', reason: NO_EMAIL };
    }
    if (outbound && carriesPrivateName(e.input, run.privateNames ?? [])) {
      return { decision: 'deny', reason: NO_PRIVATE_NAME };
    }
    const root = await $.session.root();
    if (run.agent === 'heartbeat-look' && tool === 'Edit' && pathOf(e.input) !== `${root}/projects/TASKS.md`) {
      return { decision: 'deny', reason: SUMMARY_ONLY };
    }
    if (run.agent === 'heartbeat-look' && ['Read', 'Grep', 'Glob'].includes(tool)) {
      const { transcriptPath } = await $.session.info();
      const folders = [$.plugin.root, transcriptPath.replace(/\.jsonl$/, '')];
      if (!readsAllowed(tool, e.input, root, folders)) {
        return { decision: 'deny', reason: LOOK_READS };
      }
    }
    if (run.agent === 'brain-refresh' && (tool === 'Edit' || tool === 'Write') && !isInside(pathOf(e.input), root)) {
      return { decision: 'deny', reason: HOME_ONLY };
    }
    return run.agent === 'brain-refresh' && tool === 'Bash' ? next(e) : { decision: 'allow' };
  }).catch(($, e, next) => next(e));

  // An agent ends by handing its report back rather than with an answer, so its one line is read off that call.
  on('tool.call', { tool: /^SubagentHandback$/ }, async ($, e, next) => {
    const result = await next(e);
    const message = 'message' in e && typeof e.message === 'string' ? e.message : '';
    const kind = message ? runKindOf(await read($, beat), e.agentId) : undefined;
    if (kind) {
      await update($, beat, (current) => {
        const run = current.runs?.[kind];
        return run ? { ...current, runs: { ...current.runs, [kind]: { ...run, line: closingLine(message) } } } : current;
      });
    }
    return result;
  });

  on('turn.complete', { reason: TURN_REASONS }, async ($, e, next) => {
    const kind = runKindOf(await read($, beat), e.agentId);
    if (kind) {
      await ended($, kind, e.reason, e.answer);
    }
    return next(e);
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e);
    const state = await read($, beat);
    if (!state.isHeartbeat || e.props.hasSurvey) {
      return below;
    }
    await read($, redrawn);
    const { Box, Text } = $.ui.resolve(e);
    const zone = state.zone ?? 'UTC';
    const now = await $.clock.now();
    const late = state.nextAt !== undefined && isLate(state.nextAt, now);
    // Drawing the band is the last place left to notice when both clocks have stopped.
    if (state.nextAt !== undefined && now - state.nextAt > STALL_MS) {
      $.clock.after(0, () => void revive($));
    }
    const { look: looking, refresh: refreshing, scout: scouting } = state.runs ?? {};
    const working = refreshing
      ? `refreshing the brain… since ${clockIn(refreshing.since, zone)}`
      : looking
        ? `looking for proposals… since ${clockIn(looking.since, zone)}`
        : scouting
          ? `scouting ${scouting.agent === 'scout' ? 'the web' : 'the home'}… since ${clockIn(scouting.since, zone)}`
          : '';
    const facts = [
      `every ${state.everyMinutes ?? 55}m`,
      state.target ? `${state.showing ?? 0} of ${state.target} proposals showing` : '',
      state.refreshedAt ? `brain refreshed ${ago(state.refreshedAt, now)}` : '',
      state.notesSent && state.notesDay === dayIn(now, zone) ? `${state.notesSent} of ${state.notesCap ?? state.notesSent} notes today` : ''
    ].filter(Boolean);
    // The time, the mark and the gaps around them.
    const width = Math.max(20, e.props.bodyColumns - 13);
    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text color="magenta">💓</Text>
          <Text weight="semibold">Heartbeat</Text>
          {working ? (
            <Text color="magenta">{`◉ ${working}`}</Text>
          ) : state.nextAt ? (
            <Text color={late ? 'yellow' : undefined} dimColor={!late}>{`○ ${nextLook(state.nextAt, now, zone)}`}</Text>
          ) : null}
        </Box>
        <Box paddingLeft={3}>
          <Text dimColor>{facts.join(' · ')}</Text>
        </Box>
        {(state.log ?? []).map((event) => {
          const view = eventView(event, zone);
          return (
            <Box paddingLeft={3} gap={1}>
              <Text dimColor>{clockIn(event.at, zone)}</Text>
              <Text color={view.color} dimColor={!view.color}>{view.mark}</Text>
              <Text dimColor={!view.color}>{clip(view.text, width)}</Text>
            </Box>
          );
        })}
        {below}
      </Box>
    );
  });

  // A sidebar click can land after a half-written prompt; the decision runs, the prompt never reaches the model, and
  // the draft goes back in the box.
  on('prompt.submit', { text: MESSAGE_AT_END }, async ($, e, next) => {
    const found = e.command ? null : decisionInDraft(e.text);
    return found ? dropped($, await decide($, found), found.draft) : next(e);
  });
};
