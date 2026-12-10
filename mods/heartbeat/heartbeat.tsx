import { atom, read, update } from 'claude-code';
import type { EngineInterface, On } from 'claude-code';

import { expandHome } from '../manuals/repo';
import { HEARTBEAT_FEATURE } from '../shared/catalog';
import { cliArgv, errorText } from '../shared/cli';
import { privateNames } from '../shared/private-names';
import { clip } from '../tasks/task';
import {
  HEARTBEAT_AGENTS,
  brainRefreshAgent,
  homeLensAgent,
  scoutAgent
} from './agents';
import {
  MESSAGE_AT_END,
  MESSAGE_CHOICES,
  MINUTE_MS,
  ago,
  clockIn,
  dayIn,
  decisionInDraft,
  eventView,
  insideRetryWindow,
  isLate,
  newestStamp,
  nextWake,
  noticeText,
  notesHint,
  notesSent,
  otherTranscripts,
  parseAsk,
  parseBrief,
  parseDecision,
  parseRunBrief,
  parseStatus,
  type Decision,
  type HeartbeatStatus,
  type NotesBrief
} from './beat';

import { note, runCli, workspacesNow } from './clock';
import { responsibilitiesCommand } from '../responsibilities/responsibilities';
import {
  armDue,
  runOnWake,
  giveUpOnResponsibility,
  keepDue,
  guardResponsibility,
  isResponsibilityType,
  registerResponsibilities,
  registerResponsibilityHooks,
  startHeartbeatRun,
  stopDue,
} from './responsibilities';

// The responsibility runner's state, read here for the band's line about what is running.
const runnerState = atom({ plugin: 'agentlayer', key: 'responsibilities' } as const, { agents: {}, runs: {}, lineage: {}, ended: [] });

const USAGE = `Usage: /message <${MESSAGE_CHOICES.join('|')}> <id> [--workspace=<id>]`;
// Inside the engine's short bound on every session.end hook.
const RELEASE_TIMEOUT_MS = 1000;
// TODO(windows): cmux is a macOS app, found only in /Applications.
// A run still going this long after it started is given up on; any report it sends later is still kept out.
const REFRESH_TIMEOUT_MS = 45 * MINUTE_MS;
const SCOUT_TIMEOUT_MS = 20 * MINUTE_MS;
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

// A wake overdue by more than this means its clock stopped, not that it is running a little late.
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
// keep each other alive: every wake starts the redraw afresh, and every redraw restarts a wake clock it finds stopped.
function startWakes($: EngineInterface, everyMinutes: number): void {
  ticker?.cancel();
  ticker = $.clock.every(everyMinutes * MINUTE_MS, () => void tick($));
}

function startRedraw($: EngineInterface): void {
  redraw?.cancel();
  redraw = $.clock.every(MINUTE_MS, () => void onRedraw($));
}

// A redraw that comes late woke with the machine, as the wake clock did, and that clock's own tick owns the wake: only a
// redraw on time that still finds the wake overdue calls the clock stopped.
async function onRedraw($: EngineInterface): Promise<void> {
  const [last, now] = await Promise.all([read($, redrawn), $.clock.now()]);
  await update($, redrawn, () => now);
  await giveUpOnResponsibility($);
  await keepDue($);
  if (last === 0 || now - last <= STALL_MS) {
    await revive($);
  }
}

// Several callers can find the clock stopped in the same moment; only the first restarts it and wakes.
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
    startWakes($, everyMinutes);
    await update($, beat, (current) => ({ ...current, nextAt: now + everyMinutes * MINUTE_MS }));
    await note($, { at: now, kind: 'stopped', text: `the wake due ${clockIn(nextAt, zone)} never came; the clock restarted` });
    await tick($, now - nextAt);
  } finally {
    reviving = false;
  }
}


async function said($: EngineInterface, args: readonly string[]): Promise<string> {
  return runCli($, args).then((stdout) => stdout.trim(), errorText);
}

// The CLI logs its arguments and ignores this one, so how late a wake started is on disk after the band's notes are gone.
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

// The open workspaces' titles, so a proposal or a note can name the one its session belongs in; none when cmux can't answer.
// The responsibility a wake runs when no refresh is due: the tasks job, which skips itself (no model call) when nothing it
// reads has changed. One the operator asks for, or one after a refresh, always runs.
const ON_WAKE = 'tasks';

async function wake($: EngineInterface, { force = false } = {}): Promise<void> {
  // Whatever started this wake, it is the one a late tick was waiting to make.
  settling?.cancel();
  settling = undefined;
  const ran = await runOnWake($, ON_WAKE, force);
  if (ran !== 'started') {
    await note($, { at: await $.clock.now(), kind: 'skip', text: ran === 'running' ? `${ON_WAKE} is still running` : `${ON_WAKE} is paused` });
  }
}

// When this process last started a brain refresh, and whether that start was the one retry an unfinished refresh gets.
// The status says when a refresh is due; one that never finished is tried once more, then waits out the window.
let refreshTry = { at: 0, isRetry: false };

const unfinished = (status: HeartbeatStatus): boolean => refreshTry.at > refreshedMs(status);

// A brain refresh runs in its own agent, and the wake after it reads the brain it left. Scouting for notes rides on it.
async function refresh($: EngineInterface, now: number, status: HeartbeatStatus, force = false): Promise<void> {
  refreshTry = { at: now, isRetry: unfinished(status) && insideRetryWindow(refreshTry.at, now) };
  const brief = await runCli($, ['heartbeat', 'brief', '--kind=refresh']).then(parseRunBrief, () => null);
  if (!brief) {
    await note($, { at: now, kind: 'stopped', text: "the brain refresh's task didn't read" });
  }
  const started =
    brief !== null &&
    (await startHeartbeatRun($, {
      profile: 'brain',
      agent: 'brain-refresh',
      prompt: brief.prompt,
      timeoutMs: REFRESH_TIMEOUT_MS,
      why: status.refreshWhy
    }));
  await scout($, status);
  if (!started) {
    await wake($, { force });
  }
}

// Scouting for notes rides on the refresh while the day has room, through the lens the code picks, in the agent the
// brief names: the scout for a web lens, the home lens otherwise.
async function scout($: EngineInterface, status: HeartbeatStatus): Promise<void> {
  const { agents, runs } = await read($, runnerState);
  if (!status.notes.scout || !status.notes.room || runs?.scout) {
    return;
  }
  // The scout responsibility is its pause switch: paused or retired, it has no agent registered.
  if (!agents[`${$.plugin.name}:resp-scout`]) {
    await note($, { at: await $.clock.now(), kind: 'skip', text: 'scout is paused' });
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
  await startHeartbeatRun($, { profile: 'scout', agent, prompt, timeoutMs: SCOUT_TIMEOUT_MS, privateNames: names });
}


const refreshedMs = (status: HeartbeatStatus): number => Date.parse(status.refreshedAt) || 0;

const facts = (status: HeartbeatStatus) => ({
  showing: status.proposals.showing,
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

async function ticked($: EngineInterface, status: Bound, now: number, skipped = '', refreshDeclined = false): Promise<void> {
  await update($, beat, (current) => ({ ...current, ...held(status, now), refreshDeclined }));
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
    // A status that won't read is a skip with its reason, and the next wake keeps its interval.
    await update($, beat, (current) => ({ ...current, nextAt: now + everyMinutes * MINUTE_MS }));
    await note($, { at: now, kind: 'skip', text: status });
    return;
  }
  if (!isOwner(status, owner)) {
    // The clock only runs in the session that was the heartbeat, so this session just lost the job.
    if (ticker) {
      void $.ui.toast(
        status.heartbeat
          ? 'Another session took over the heartbeat; this one stopped running its jobs.'
          : 'The heartbeat was turned off; this session stopped running its jobs.'
      );
    }
    stopClocks();
    await update($, beat, (current) => ({ ...current, isHeartbeat: false }));
    return;
  }
  startRedraw($);
  const used = await lastUse($, status.heartbeat.everyMinutes);
  // A wake holds the machine awake while its agents run, so an idle home gets none, a refresh included: one due
  // overnight runs at the first wake after the operator is back. A home it can't see is treated as in use, since
  // skipping would stop the heartbeat for good.
  if (used !== null && now - used >= status.heartbeat.everyMinutes * MINUTE_MS) {
    await ticked($, status, now, 'home idle', status.refreshDue);
    return;
  }
  if (lateMs > 0) {
    await ticked($, status, now, 'started late; waking once the machine stays awake');
    tickOnceSettled($, now);
    return;
  }
  const { runs = {} } = await read($, runnerState);
  if (runs.brain) {
    await ticked($, status, now, 'the brain refresh is still running');
    return;
  }
  const mayTry = !unfinished(status) || !refreshTry.isRetry || !insideRetryWindow(refreshTry.at, now);
  await ticked($, status, now, '', status.refreshDue && !mayTry);
  // The status says why a refresh is due, from what waits to compile; with nothing to compile it never is.
  if (status.refreshDue && mayTry) {
    await refresh($, now, status);
    return;
  }
  await wake($);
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
  startWakes($, status.heartbeat.everyMinutes);
  startRedraw($);
  await update($, beat, (current) => ({ ...current, ...held(status, now) }));
  // Responsibilities register and run only in the session that is the heartbeat; a failure leaves the wakes running.
  await registerResponsibilities($).catch(() => undefined);
  armDue($, 0);
  return status;
}

async function describe($: EngineInterface): Promise<string> {
  const [status, now, { nextAt }, owner] = await Promise.all([readStatus($), $.clock.now(), read($, beat), heldToken($)]);
  if (!status) {
    return "Couldn't read the heartbeat's status.";
  }
  const showing = `${status.proposals.showing} proposals showing`;
  if (!status.heartbeat) {
    return `No heartbeat. ${showing}. /heartbeat makes this session the one.`;
  }
  const mine = isOwner(status, owner);
  const who = mine ? 'This session' : 'Another session';
  const used = await lastUse($, status.heartbeat.everyMinutes);
  const activity = used === null ? "its sessions can't be seen" : used === 0 ? 'no other session yet' : `last activity ${Math.round((now - used) / MINUTE_MS)}m ago`;
  const next = mine && nextAt ? ` Its ${nextWake(nextAt, now, status.timezone)}.` : '';
  return `${who} is the heartbeat, every ${status.heartbeat.everyMinutes}m, skipping a wake when no other session in the home was active in that time (${activity}) and the tasks job when nothing it reads changed. ${showing}.${next}${notesHint($.plugin.name, status.notes)}`;
}

async function heartbeat($: EngineInterface, args: string): Promise<string> {
  const ask = parseAsk(args);
  if (ask.kind === 'responsibilities') {
    return (await responsibilitiesCommand($, ask.args)).text ?? '';
  }
  // A wake the operator asks for, or a status check, also finds a wake clock that stopped.
  if (ask.kind === 'status' || ask.kind === 'now') {
    await revive($);
  }
  if (ask.kind === 'status') {
    return describe($);
  }
  if (ask.kind === 'now') {
    // The heartbeat's own tab refreshes the brain first when one is due; anywhere else it runs the tasks job only.
    const [status, owner, { runs = {} }] = await Promise.all([readStatus($), heldToken($), read($, runnerState)]);
    if (runs.brain) {
      return 'A brain refresh is already running; the band says when it ends.';
    }
    if (runs[ON_WAKE]) {
      return `The ${ON_WAKE} job is already running; the band says when it ends.`;
    }
    if (isOwner(status, owner) && status.refreshDue) {
      const now = await $.clock.now();
      $.clock.after(0, () => void refresh($, now, status, true));
      return 'Refreshing the brain, then looking at the tasks.';
    }
    $.clock.after(0, () => void wake($, { force: true }));
    return 'Looking at the tasks now.';
  }
  if (ask.kind === 'scout') {
    const [status, owner, { runs = {} }] = await Promise.all([readStatus($), heldToken($), read($, runnerState)]);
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
  if (!bound) {
    return text;
  }
  // The first wake is a wake like any other: a brain that needs refreshing is refreshed first, then the tasks job.
  const now = await $.clock.now();
  const first = bound.refreshDue
    ? { start: () => void refresh($, now, bound, true), says: `Refreshing the brain first (${bound.refreshWhy}), then looking at the tasks.` }
    : { start: () => void wake($, { force: true }), says: 'Looking at the tasks now.' };
  $.clock.after(0, first.start);
  return `${text}${notesHint($.plugin.name, bound.notes)} ${first.says}`;
}

const isHeartbeatType = ($: EngineInterface, type: string): boolean =>
  Object.keys(HEARTBEAT_AGENTS).some((name) => type === `${$.plugin.name}:${name}`);

// A heartbeat agent's report, and a responsibility's, stays out of the conversation: theirs is in Proposals, the notes,
// the brain, or the responsibility's own reports and state.
const keptOut = ($: EngineInterface, type: string): boolean => isHeartbeatType($, type) || isResponsibilityType($, type);

// Spelled out so the host lists the matcher; `isHeartbeatType` holds it to the registered names.
const HEARTBEAT_TYPE = /:(scout|home-lens|brain-refresh)$/;

export const registerHeartbeat = (on: On): void => {
  registerResponsibilityHooks(on);
  on('session.start', { isInteractive: true }, async ($, e, next) => {
    await Promise.all(HEARTBEAT_FEATURE.commands.map((command) => $.command.register(command)));
    // An agent that couldn't be registered fails to spawn, and the band says so; nothing else depends on it.
    const plugin = $.plugin.name;
    await Promise.all(
      [scoutAgent(plugin), homeLensAgent(plugin), brainRefreshAgent(plugin)].map((agent) =>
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

  // `/heartbeat responsibilities …` opens the pane on what the heartbeat runs, or runs, pauses or resumes one.
  on('command.run', { command: 'heartbeat' }, async ($, e) => {
    const ask = parseAsk(e.args);
    return ask.kind === 'responsibilities' ? responsibilitiesCommand($, ask.args) : { text: await heartbeat($, e.args) };
  });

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

  // Every run the heartbeat started, a responsibility's or its own, is held to its own tools by the runner's guard; a
  // call it hands on, and anyone else's, keeps the engine's own check. A failure here leaves the call to that check.
  on('tool.check', async ($, e, next) => {
    const verdict = await guardResponsibility($, e);
    return verdict && verdict !== 'engine' ? verdict : next(e);
  }).catch(($, e, next) => next(e));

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
    const { brain: refreshing, scout: scouting, ...others } = (await read($, runnerState)).runs ?? {};
    const [running] = Object.values(others);
    const working = refreshing
      ? `refreshing the brain${refreshing.why ? ` (${refreshing.why})` : ''}… since ${clockIn(refreshing.since, zone)}`
      : running
        ? `running ${running.name}… since ${clockIn(running.since, zone)}`
        : scouting
          ? `scouting ${scouting.agent === 'scout' ? 'the web' : 'the home'}… since ${clockIn(scouting.since, zone)}`
          : '';
    const facts = [
      `every ${state.everyMinutes ?? 55}m`,
      state.showing !== undefined ? `${state.showing} proposals showing` : '',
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
            <Text color={late ? 'yellow' : undefined} dimColor={!late}>{`○ ${nextWake(state.nextAt, now, zone)}`}</Text>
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
