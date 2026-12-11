import { atom, read, update } from 'claude-code';
import type { EngineInterface, On } from 'claude-code';

import { TURN_REASONS } from '../shared/turns';
import type { AgentRules, ResponsibilityRun, RunnerState } from '../types';
import { carriesEmail, carriesPrivateName } from '../shared/private-names';
import { HEARTBEAT_AGENTS, type HeartbeatAgent } from './agents';
import {
  agentTool,
  ENGINE_TOOLS,
  MINUTE_MS,
  brainRefreshTools,
  closingLine,
  homeLensTools,
  isInside,
  isLate,
  leavesMachine,
  parseStatus,
  scoutTools
} from './beat';
import { note, runCli, SETTLE_MS, workspacesNow } from './clock';

/**
 * The heartbeat's responsibility runner: it registers one agent per runnable responsibility file, wakes when one is due
 * (an idle home included), runs one at a time, guards each run and everything the run starts, and hands its last line
 * to the CLI, which keeps the state, writes the report and alerts the operator. Every decision about what to run and
 * what a run meant is the CLI's (`src/responsibilities/`); this module only drives the engine.
 */

// The heartbeat's own state, read here for whether this session is the heartbeat and whether a refresh is running.
const beat = atom({ plugin: 'agentlayer', key: 'heartbeat' } as const, { owner: '' });

const EMPTY_RUNNER: RunnerState = { agents: {}, runs: {}, lineage: {}, ended: [] };
const runner = atom({ plugin: 'agentlayer', key: 'responsibilities' } as const, EMPTY_RUNNER);

const textField = (value: unknown, key: string): string | undefined => {
  const field: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
  return typeof field === 'string' ? field : undefined;
};

const isAgentRules = (value: unknown): value is AgentRules =>
  textField(value, 'agentName') !== undefined &&
  textField(value, 'name') !== undefined &&
  typeof value === 'object' &&
  value !== null &&
  'tools' in value &&
  Array.isArray(value.tools);

const PREFIX = 'resp-';
// How many agents deep a run's lineage is followed through the engine's own list.
const MAX_LINEAGE = 8;

// A run the agreement guard holds: a responsibility's, not one of the heartbeat's own.
const isAgreementRun = (run: ResponsibilityRun): boolean => run.profile === undefined;

// Responsibilities wait for each other; the heartbeat's own jobs, files or not, never make one wait.
const holdsTheQueue = (run: ResponsibilityRun): boolean => isAgreementRun(run) && run.handler === undefined;

// One run changed by name, the rest as they were; a run that already ended is left ended.
const withRun = (state: RunnerState, name: string, change: (run: ResponsibilityRun) => ResponsibilityRun): RunnerState => {
  const run = state.runs?.[name];
  return run ? { ...state, runs: { ...state.runs, [name]: change(run) } } : state;
};
// A due responsibility is looked for at least this often, so a "run now" asked from another session waits no longer.
const RECHECK_MS = 5 * MINUTE_MS;
const ENDED_KEPT = 50;
const NOT_OWN_TOOL = "A responsibility runs only the tools its agreement allows.";
const ENDED_RUN = 'This responsibility run has ended.';
const ORPHANED_RUN = "The heartbeat lost this run's record (its session was cleared), so the run can't act; the next one starts afresh.";
const WRITE_OUTSIDE = "A responsibility writes only to its reports and scratch folders and the worktrees it made, never into a .git folder.";
const COMMAND_REFUSED =
  "A responsibility runs only the shell commands its agreement names, one at a time (no ; && | or redirects), plus read-only git, and never pushes, merges, resets or rebases. A granted commit is `git -C <its worktree> -c core.hooksPath=/dev/null commit …`, so the repo's hooks don't run.";
const STARTED_ONLY_BY_HEARTBEAT = 'Only the heartbeat starts a responsibility, on the task its code writes.';
const NOT_OWN_WORKTREE = 'A responsibility removes only the worktrees it made.';
const NOT_OWN_NAME = 'A responsibility proposes under its own name.';
const HOST_TOOL_WRITES = "A responsibility's host tools only read; its writes go through Write and Edit, inside its own folders.";

let dueTimer: { cancel: () => void } | undefined;
let checking = false;
// When the due clock last showed life (armed, or a check started), so a timer the engine dropped or a check stuck on a
// CLI that never answers is noticed: the chain re-arms at least every few minutes, so a long silence means it stopped.
let dueSeenAt = 0;
const DUE_STALL_MS = 10 * MINUTE_MS;

export function isResponsibilityType($: EngineInterface, type: string | undefined): boolean {
  return typeof type === 'string' && type.startsWith(`${$.plugin.name}:${PREFIX}`);
}

// Spelled out so the host lists the matcher; `isResponsibilityType` holds it to this plugin's own agents.
const RESPONSIBILITY_TYPE = /:resp-[a-z0-9-]+$/;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** Registers every runnable responsibility as an agent; one whose rules changed is registered again (hot reload). */
export async function registerResponsibilities($: EngineInterface): Promise<void> {
  const listed = parseJson(await runCli($, ['responsibility', 'agents']).catch(() => '[]'));
  const agents = Array.isArray(listed) ? listed.filter(isAgentRules) : [];
  const { agents: known } = await read($, runner);
  const registered = await Promise.all(
    agents.map(async (agent) => {
      const type = `${$.plugin.name}:${agent.agentName}`;
      if (JSON.stringify(known[type]) === JSON.stringify(agent)) {
        return [type, agent] as const;
      }
      const ok = await $.agent
        .register({
          name: agent.agentName,
          description: agent.description,
          prompt: agent.prompt,
          tools: agent.tools,
          ...(agent.model ? { model: agent.model } : {}),
          ...(agent.omitClaudeMd ? { omitClaudeMd: true as const } : {})
        })
        .then(
          () => true,
          () => false
        );
      return ok ? ([type, agent] as const) : null;
    })
  );
  await update($, runner, (current) => ({
    ...current,
    agents: Object.fromEntries(registered.filter((entry): entry is readonly [string, AgentRules] => entry !== null))
  }));
}

/** Arms the due clock: at the next due time, and at least every five minutes, it starts what's due. */
export function armDue($: EngineInterface, delayMs = 0): void {
  dueTimer?.cancel();
  const armedAt = $.clock.now();
  dueTimer = $.clock.after(delayMs, async () => {
    dueTimer = undefined;
    const now = await $.clock.now();
    // A timer that fires late woke with the machine; it waits for the machine to stay awake before starting a run.
    if (delayMs > 0 && isLate((await armedAt) + delayMs, now)) {
      dueSeenAt = now;
      armDue($, SETTLE_MS);
      return;
    }
    await checkDue($);
  });
}

export function stopDue(): void {
  dueTimer?.cancel();
  dueTimer = undefined;
  dueSeenAt = 0;
}

/** Called each minute by the heartbeat's redraw: restarts a due clock that stopped, as the redraw does the wake clock. */
export async function keepDue($: EngineInterface): Promise<void> {
  const [now, { isHeartbeat }] = await Promise.all([$.clock.now(), read($, beat)]);
  if (isHeartbeat !== true || dueSeenAt === 0 || now - dueSeenAt <= DUE_STALL_MS) {
    dueSeenAt ||= now;
    return;
  }
  checking = false;
  dueSeenAt = now;
  await note($, { at: now, kind: 'stopped', text: 'the due clock stopped; it restarted' });
  armDue($, 0);
}

async function checkDue($: EngineInterface): Promise<void> {
  if (checking) {
    return;
  }
  checking = true;
  dueSeenAt = await $.clock.now();
  let wait: number | undefined = RECHECK_MS;
  try {
    const heartbeat = await read($, beat);
    if (heartbeat.isHeartbeat !== true) {
      wait = undefined;
      stopDue();
      return;
    }
    // A brain refresh goes first, so every run reads a fresh brain; its end starts this check again.
    if ((await read($, runner)).runs?.brain) {
      return;
    }
    await registerResponsibilities($);
    const plan = parseJson(await runCli($, ['responsibility', 'due', `--owner=${heartbeat.owner}`]).catch(() => 'null'));
    // The home's heartbeat moved to another session, or was turned off: this one stops before its next wake says so.
    if (isStoodDown(plan)) {
      wait = undefined;
      stopDue();
      await update($, beat, (current) => ({ ...current, isHeartbeat: false }));
      await note($, { at: await $.clock.now(), kind: 'stopped', text: 'another session holds the heartbeat now' });
      return;
    }
    const due = isPlan(plan) ? plan.due : [];
    const { runs } = await read($, runner);
    const first = due[0];
    // Responsibilities run one at a time; the heartbeat's own runs go beside them, except a refresh begun since the plan
    // was read, which every run waits for.
    if (!Object.values(runs ?? {}).some(holdsTheQueue) && !runs?.brain && first) {
      await start($, first.name);
    }
    const now = await $.clock.now();
    const nextAt = isPlan(plan) && plan.nextAt ? Date.parse(plan.nextAt) : NaN;
    wait = Number.isFinite(nextAt) ? Math.max(MINUTE_MS, Math.min(nextAt - now, RECHECK_MS)) : RECHECK_MS;
  } finally {
    checking = false;
    // Whatever failed above, the clock keeps running; a heartbeat that moved away stopped it on purpose.
    if (wait !== undefined) {
      armDue($, wait);
    }
  }
}

/**
 * Runs a responsibility the heartbeat runs on its own wake (`schedule: heartbeat`), now: once, unless it's already
 * running. Says what it did, for the tick's band line; a paused or retired one has no agent and doesn't run.
 */
export async function runOnWake($: EngineInterface, name: string, force = false): Promise<'started' | 'running' | 'off'> {
  await registerResponsibilities($);
  const { agents, runs } = await read($, runner);
  if (runs?.[name]) {
    return 'running';
  }
  if (!agents[`${$.plugin.name}:${PREFIX}${name}`]) {
    return 'off';
  }
  await start($, name, force);
  return 'started';
}

interface Plan {
  due: { name: string }[];
  nextAt: string | null;
}

const isPlan = (value: unknown): value is Plan =>
  typeof value === 'object' && value !== null && 'due' in value && Array.isArray(value.due);

const isStoodDown = (value: unknown): boolean => typeof value === 'object' && value !== null && Reflect.get(value, 'owner') === false;
// What a brief says to a session that no longer holds the heartbeat.
const STOOD_DOWN = '{"owner":false}';

// Names a start is under way for, and since when: claimed before anything is awaited, so two starts of one run never
// overlap. A claim outlives every CLI call's timeout only when the engine dropped the start mid-way, so it lapses then.
const starting = new Map<string, number>();
const CLAIM_MS = 5 * MINUTE_MS;

const claim = (name: string): boolean => {
  const at = Date.now();
  if (at - (starting.get(name) ?? 0) < CLAIM_MS) {
    return false;
  }
  starting.set(name, at);
  return true;
};

async function start($: EngineInterface, name: string, force = false): Promise<void> {
  if (!claim(name)) {
    return;
  }
  try {
    await startOnce($, name, force);
  } finally {
    starting.delete(name);
  }
}

async function startOnce($: EngineInterface, name: string, force: boolean): Promise<void> {
  const { agents, runs } = await read($, runner);
  if (runs?.[name]) {
    return;
  }
  const type = `${$.plugin.name}:${PREFIX}${name}`;
  const rules = agents[type];
  // An unattended start names the heartbeat, so a session another took it from starts nothing; one the operator asked
  // for (forced) runs as asked, wherever it was typed.
  const { isHeartbeat, owner } = await read($, beat);
  const args = [
    'responsibility',
    'brief',
    name,
    `--workspaces=${JSON.stringify(await workspacesNow($))}`,
    ...(force ? ['--force'] : isHeartbeat === true && owner ? [`--owner=${owner}`] : [])
  ];
  const brief = await runCli($, args).catch(() => '');
  const now = await $.clock.now();
  if (brief.trim() === STOOD_DOWN) {
    stopDue();
    await update($, beat, (current) => ({ ...current, isHeartbeat: false }));
    await note($, { at: now, kind: 'stopped', text: 'another session holds the heartbeat now' });
    return;
  }
  // A brain refresh that began while the brief was read goes first: the job waits for the next check.
  if (rules && !rules.handler && (await read($, runner)).runs?.brain) {
    return;
  }
  // A job whose gate found nothing changed spends no run: its schedule moves on and the band says why.
  const skip = /^skip:\s*(.+)/.exec(brief.trim());
  if (rules && skip) {
    await runCli($, ['responsibility', 'skipped', name, `--why=${skip[1] ?? ''}`]).catch(() => '');
    await note($, { at: now, kind: 'skip', text: `${name}: ${skip[1] ?? 'skipped'}` });
    return;
  }
  if (!rules || !brief.trim()) {
    await note($, { at: now, kind: 'stopped', text: `${name} didn't start: ${rules ? 'its brief didn’t read' : 'its agent isn’t registered'}` });
    return;
  }
  const started = await $.agent
    .spawn({ prompt: brief, subagentType: type, description: `Responsibility: ${name}` })
    .catch((error: unknown) => ({ deny: error instanceof Error ? error.message : String(error) }));
  if (started.deny !== undefined) {
    await note($, { at: now, kind: 'stopped', text: `${name} didn't start: ${started.deny}` });
    return;
  }
  // Every guard below knows the run by its id, so one that can't be named would run unguarded. Core sets the id; a
  // spawn a hook answered (the test kit's) has none, and the engine's agent list names it instead.
  const description = `Responsibility: ${name}`;
  const id =
    started.agentId ?? (await $.agent.list().catch(() => [])).find((agent) => agent.description === description)?.id;
  if (id === undefined) {
    await note($, { at: now, kind: 'stopped', text: `${name} didn't start: the engine gave its agent no id to guard it by` });
    return;
  }
  await update($, runner, (current) => ({
    ...current,
    runs: {
      ...current.runs,
      [name]: {
        id,
        name,
        since: now,
        timeoutMs: rules.timeoutMinutes * MINUTE_MS,
        worktrees: [...(rules.worktrees ?? [])],
        ...(rules.handler ? { handler: rules.handler } : {})
      }
    }
  }));
  await runCli($, ['responsibility', 'started', name]).catch(() => '');
  // The heartbeat's own jobs show as working on the band's top line; a responsibility's start is worth a line of its own.
  if (!rules.handler) {
    await note($, { at: now, kind: 'responsibility', text: `${name} started`, outcome: 'running' });
  }
}

// The band's proposal count and the brain's last refresh, read again once a run changed them, not only at the next wake.
async function recount($: EngineInterface): Promise<void> {
  const status = parseStatus(await runCli($, ['heartbeat', 'status', '--json']).catch(() => ''));
  if (status) {
    await update($, beat, (current) => ({ ...current, showing: status.proposals.showing, refreshedAt: Date.parse(status.refreshedAt) || 0 }));
  }
}

// The run's end can be reached twice at once (its turn completing as its timeout passes); the first to get here ends it.
const finishing = new Set<string>();

async function finish($: EngineInterface, runId: string, answer: string, reason = 'answer'): Promise<void> {
  const run = Object.values((await read($, runner)).runs ?? {}).find((item) => item.id === runId);
  if (!run || finishing.has(run.id)) {
    return;
  }
  finishing.add(run.id);
  await update($, runner, (current) => ({
    ...current,
    runs: Object.fromEntries(Object.entries(current.runs ?? {}).filter(([, item]) => item.id !== run.id)),
    ended: [run.id, ...Object.entries(current.lineage).filter(([, owner]) => owner === run.id).map(([id]) => id), ...current.ended].slice(0, ENDED_KEPT),
    lineage: Object.fromEntries(Object.entries(current.lineage).filter(([, owner]) => owner !== run.id))
  }));
  if (run.profile) {
    await endHeartbeatRun($, run, reason, answer);
    finishing.delete(run.id);
    return;
  }
  const now = await $.clock.now();
  const seconds = Math.round((now - run.since) / 1000);
  const result = parseJson(
    await runCli(
      $,
      ['responsibility', 'ended', run.name, `--seconds=${seconds}`, `--worktrees=${JSON.stringify(run.worktrees)}`],
      answer
    ).catch(() => 'null')
  );
  finishing.delete(run.id);
  const line = `${run.name}: ${textField(result, 'line') ?? 'ended'}`;
  await note($, { at: now, kind: 'responsibility', text: line, outcome: textField(result, 'outcome') ?? 'error' });
  // A heartbeat job's work (the tasks summary, its cards) shows on the dashboard, which no other redraw rebuilds, and in
  // the band's count.
  if (run.handler) {
    await runCli($, ['dashboard']).catch(() => undefined);
    await recount($);
  }
  // Asked for with /heartbeat now in another session, where no band shows it.
  if ((await read($, beat)).isHeartbeat !== true) {
    void $.ui.toast(line);
  }
  armDue($, 0);
}

/** A run past its timeout ends as an error, so one stuck run never blocks the rest. */
export async function giveUpOnResponsibility($: EngineInterface): Promise<void> {
  const [{ runs }, now] = await Promise.all([read($, runner), $.clock.now()]);
  await Promise.all(
    Object.values(runs ?? {})
      .filter((run) => now - run.since >= run.timeoutMs)
      .map((run) => finish($, run.id, `It didn't finish within ${Math.round(run.timeoutMs / MINUTE_MS)} minutes.`, 'timeout'))
  );
}

const commandOf = (input: unknown): string => (textField(input, 'command') ?? '').trim();

const pathOf = (input: unknown): string => textField(input, 'file_path') ?? '';

// Git runs in two shapes only, judged on the words the shell passes, never on the text: a read in a named repo, or a
// granted add or commit in the run's own worktree. Reads write no ref, index or tree; the options that would write a
// file or run a program from a repo's config are refused whatever the subcommand.
const READ_VERBS: readonly string[] = ['log', 'diff', 'show', 'blame', 'status', 'merge-base', 'rev-parse', 'rev-list', 'range-diff', 'ls-files'];
const WRITING_OPTION = /^--(output|no-index|ext-diff|textconv)\b/;
// A commit runs the repo's hooks, scripts the run could have written itself, so a run's commit switches them off.
const HOOKS_OFF = 'core.hooksPath=/dev/null';

/**
 * The words the shell passes for a command `chains` already let through: bare text and quoted text, nothing expanded.
 */
const wordsOf = (command: string): string[] =>
  (command.match(/(?:[^\s'"]+|'[^']*'|"[^"]*")+/g) ?? []).map((word) => word.replace(/'([^']*)'|"([^"]*)"/g, '$1$2'));
// A run never writes git's own files: a hook, a config or a gitdir pointer would run or redirect what git does next.
const DOT_GIT = /(^|\/)\.git(\/|$)/;
// Tools that steer the run rather than act; anything else of the host's must say it only reads.
const FLOW_TOOLS: readonly string[] = ['Agent', 'Skill', 'TodoWrite'];
// How many folders deep a path is followed up before it counts as unplaceable.
const MAX_DEPTH = 64;
// A command is judged by its first words, so anything that could start a second one is refused outright:
// a control character outside quotes, an expansion inside double quotes, or a quote left open.
const CONTROL = /[;&|<>`$()\n\\]/;
const EXPANDS = /[`$\\]/;

const chains = (command: string): boolean =>
  [...command].reduce<'none' | 'single' | 'double' | 'chain'>((quote, char) => {
    if (quote === 'chain') {
      return quote;
    }
    if (quote === 'single') {
      return char === "'" ? 'none' : quote;
    }
    if (quote === 'double') {
      return char === '"' ? 'none' : EXPANDS.test(char) ? 'chain' : quote;
    }
    return char === "'" ? 'single' : char === '"' ? 'double' : CONTROL.test(char) ? 'chain' : 'none';
  }, 'none') !== 'none';

/**
 * Where a path really lands, through any symbolic link on the way, or undefined when it can't be placed: the path
 * itself when it exists, else the deepest folder above it that does, resolved, plus the names below it. A link that
 * leads nowhere, or a `..` below what exists, can't be placed.
 */
async function placed($: EngineInterface, path: string, depth = 0): Promise<string | undefined> {
  if (!path.startsWith('/') || depth > MAX_DEPTH) {
    return undefined;
  }
  // The engine answers a refused look with no realPath and rejects only for a path that isn't there.
  const own = await $.fs.stat(path, { resolve: true }).catch(() => undefined);
  if (own !== undefined) {
    return own.realPath;
  }
  const cut = path.lastIndexOf('/');
  const name = path.slice(cut + 1);
  if (name === '' || name === '.' || name === '..') {
    return undefined;
  }
  const folder = await placed($, path.slice(0, cut) || '/', depth + 1);
  return folder === undefined ? undefined : `${folder.replace(/\/$/, '')}/${name}`;
}

async function landsInside($: EngineInterface, path: string, roots: readonly string[]): Promise<boolean> {
  const [target, ...real] = await Promise.all([placed($, path), ...roots.map((root) => placed($, root))]);
  return target !== undefined && real.some((root) => root !== undefined && (target === root || isInside(target, root)));
}

/**
 * The run an agent belongs to: the run itself or any agent it started at any depth, by the lineage first, then by the
 * parent the engine lists (a child can act before its spawn hook recorded it). Undefined for anyone else's agent.
 */
async function runOfAgent($: EngineInterface, agentId: string, state: RunnerState): Promise<ResponsibilityRun | undefined> {
  const runs = Object.values(state.runs ?? {});
  const byId = (id: string | undefined): ResponsibilityRun | undefined => runs.find((run) => run.id === id);
  const known = byId(agentId) ?? byId(state.lineage[agentId]);
  if (known || (runs.length === 0 && state.ended.length === 0)) {
    return known;
  }
  const parents = new Map((await $.agent.list().catch(() => [])).map((agent) => [agent.id, agent.parentId]));
  const climb = (id: string | undefined, depth: number): ResponsibilityRun | 'ended' | undefined =>
    id === undefined || depth >= MAX_LINEAGE
      ? undefined
      : state.ended.includes(id)
        ? 'ended'
        : (byId(id) ?? byId(state.lineage[id]) ?? climb(parents.get(id), depth + 1));
  const owner = climb(parents.get(agentId), 0);
  // A child that acts only after its run ended belongs to that run, so it is ended too.
  if (owner === 'ended') {
    await update($, runner, (current) => ({ ...current, ended: [agentId, ...current.ended].slice(0, ENDED_KEPT) }));
    return undefined;
  }
  if (owner) {
    await update($, runner, (current) => ({ ...current, lineage: { ...current.lineage, [agentId]: owner.id } }));
  }
  return owner;
}

export function isHeartbeatType($: EngineInterface, type: string): boolean {
  return Object.keys(HEARTBEAT_AGENTS).some((name) => type === `${$.plugin.name}:${name}`);
}

/**
 * A heartbeat or responsibility agent, or one it started, that the runner holds no record of: a /clear emptied the
 * session state while it ran. With no agreement left to hold it to, it may do nothing.
 */
async function isOrphanedRun($: EngineInterface, agentId: string): Promise<boolean> {
  const agents = new Map((await $.agent.list().catch(() => [])).map((agent) => [agent.id, agent]));
  const climb = (id: string | undefined, depth: number): boolean => {
    const agent = id === undefined || depth >= MAX_LINEAGE ? undefined : agents.get(id);
    return agent !== undefined && (isResponsibilityType($, agent.type) || isHeartbeatType($, agent.type) || climb(agent.parentId, depth + 1));
  };
  return climb(agentId, 0);
}

/**
 * The guard for a responsibility's run and everything it started: its tools only (the host's must only read), its
 * writes inside its reports, scratch and own worktrees through any link and never into git's own files, its shell
 * commands by declared prefix, read-only git or a granted commit in its own worktree, one at a time, and nothing at all
 * once the run has ended. Returns null for a call that isn't a responsibility's.
 */
export async function guardResponsibility(
  $: EngineInterface,
  e: { agentId?: string; tool: string; input: unknown; isReadOnly?: true }
): Promise<{ decision: 'allow' | 'deny'; reason?: string } | 'engine' | null> {
  if (e.agentId === undefined) {
    return null;
  }
  const state = await read($, runner);
  if (state.ended.includes(e.agentId)) {
    return { decision: 'deny', reason: ENDED_RUN };
  }
  const run = await runOfAgent($, e.agentId, state);
  if (!run && (await read($, runner)).ended.includes(e.agentId)) {
    return { decision: 'deny', reason: ENDED_RUN };
  }
  if (!run) {
    return (await isOrphanedRun($, e.agentId)) ? { decision: 'deny', reason: ORPHANED_RUN } : null;
  }
  if (run.profile) {
    return guardHeartbeatRun($, run, String(e.tool), e.input);
  }
  const rules = state.agents[`${$.plugin.name}:${PREFIX}${run.name}`];
  const tool = String(e.tool);
  if (!rules || ![...rules.tools, ...ENGINE_TOOLS].includes(tool)) {
    return { decision: 'deny', reason: NOT_OWN_TOOL };
  }
  if (tool === 'Write' || tool === 'Edit') {
    const path = pathOf(e.input);
    const target = await placed($, path);
    const inside =
      target !== undefined && ![path, target].some((item) => DOT_GIT.test(item)) && (await landsInside($, target, [...rules.writeRoots, ...run.worktrees]));
    return inside ? { decision: 'allow' } : { decision: 'deny', reason: WRITE_OUTSIDE };
  }
  if (tool === 'Bash') {
    const command = commandOf(e.input);
    if (chains(command)) {
      return { decision: 'deny', reason: COMMAND_REFUSED };
    }
    const words = wordsOf(command);
    const [program, flag, repo = '', verb = '', next = '', after = ''] = words;
    const inRepo = program === 'git' && flag === '-C' && repo !== '';
    const reading =
      inRepo && (READ_VERBS.includes(verb) || (verb === 'worktree' && next === 'list')) && !words.some((word) => WRITING_OPTION.test(word));
    const committing =
      inRepo &&
      (verb === 'add' || (verb === '-c' && next === HOOKS_OFF && after === 'commit')) &&
      rules.grants.includes('git-commit-in-worktree') &&
      (await landsInside($, repo, run.worktrees));
    // A declared command never names git: git runs only in the two shapes above.
    const declared =
      program !== 'git' &&
      rules.commands.some((prefix) => {
        const declaredWords = wordsOf(prefix);
        return declaredWords.length > 0 && declaredWords.every((word, index) => words[index] === word);
      });
    return reading || committing || declared ? 'engine' : { decision: 'deny', reason: COMMAND_REFUSED };
  }
  // A card's badge says which responsibility stands behind it, so a run proposes and retires under its own name only.
  if (tool === agentTool($.plugin.name, 'proposal_add') && textField(e.input, 'responsibility') !== run.name) {
    return { decision: 'deny', reason: `${NOT_OWN_NAME} Pass responsibility: "${run.name}".` };
  }
  if (tool === agentTool($.plugin.name, 'remove_worktree')) {
    const own = await landsInside($, textField(e.input, 'worktreePath') ?? '', run.worktrees);
    return own ? { decision: 'allow' } : { decision: 'deny', reason: NOT_OWN_WORKTREE };
  }
  const steers = tool.startsWith('mcp__') || FLOW_TOOLS.includes(tool) || ENGINE_TOOLS.includes(tool);
  return steers || e.isReadOnly === true ? { decision: 'allow' } : { decision: 'deny', reason: HOST_TOOL_WRITES };
}

const OWN_TOOLS_ONLY = 'A heartbeat agent runs its own tools only.';
const NO_EMAIL = "The scout's searches and fetches never carry an email address.";
const NO_PRIVATE_NAME = "The scout's searches and fetches never carry a name from the operator's private folders.";
const HOME_ONLY = 'The brain refresh writes inside the home only.';

const toolsOfAgent = (agent: string, plugin: string): string[] =>
  agent === 'scout' ? scoutTools(plugin) : agent === 'brain-refresh' ? brainRefreshTools(plugin) : homeLensTools(plugin);

/**
 * The guard for the heartbeat's own runs: each agent its own tools; the scout's calls that leave the machine never
 * carry an email or a private name; the refresh writes inside the home, and its shell keeps the engine's own check.
 */
async function guardHeartbeatRun(
  $: EngineInterface,
  run: ResponsibilityRun,
  tool: string,
  input: unknown
): Promise<{ decision: 'allow' | 'deny'; reason?: string } | 'engine'> {
  if (![...toolsOfAgent(run.agent ?? '', $.plugin.name), ...ENGINE_TOOLS].includes(tool)) {
    return { decision: 'deny', reason: OWN_TOOLS_ONLY };
  }
  const outbound = run.agent === 'scout' && leavesMachine($.plugin.name, tool);
  if (outbound && carriesEmail(input)) {
    return { decision: 'deny', reason: NO_EMAIL };
  }
  if (outbound && carriesPrivateName(input, run.privateNames ?? [])) {
    return { decision: 'deny', reason: NO_PRIVATE_NAME };
  }
  const root = await $.session.root();
  if (run.agent === 'brain-refresh' && (tool === 'Edit' || tool === 'Write') && !(await landsInside($, pathOf(input), [root]))) {
    return { decision: 'deny', reason: HOME_ONLY };
  }
  return run.agent === 'brain-refresh' && tool === 'Bash' ? 'engine' : { decision: 'allow' };
}

const PROFILE_WORDS = { brain: 'brain refresh', scout: 'scout' } as const;

/**
 * Starts one of the heartbeat's own runs (a brain refresh, a scouting pass) on the runner, in the agent it names, on
 * the task the CLI wrote whole. Says whether it started; the band says why when it didn't.
 */
interface HeartbeatRunAsk {
  profile: 'brain' | 'scout';
  agent: HeartbeatAgent;
  prompt: string;
  timeoutMs: number;
  privateNames?: string[];
  why?: string;
}

export async function startHeartbeatRun($: EngineInterface, ask: HeartbeatRunAsk): Promise<boolean> {
  if (!claim(ask.profile)) {
    return false;
  }
  try {
    return await startHeartbeatRunOnce($, ask);
  } finally {
    starting.delete(ask.profile);
  }
}

async function startHeartbeatRunOnce(
  $: EngineInterface,
  { profile, agent, prompt, timeoutMs, privateNames = [], why = '' }: HeartbeatRunAsk
): Promise<boolean> {
  if ((await read($, runner)).runs?.[profile]) {
    return false;
  }
  const since = await $.clock.now();
  const description = HEARTBEAT_AGENTS[agent];
  const started = await $.agent
    .spawn({ prompt, subagentType: `${$.plugin.name}:${agent}`, description })
    .catch((error: unknown) => ({ deny: error instanceof Error ? error.message : String(error) }));
  const id =
    started.deny === undefined
      ? (started.agentId ?? (await $.agent.list().catch(() => [])).find((item) => item.description === description)?.id)
      : undefined;
  if (id === undefined) {
    const why = started.deny ? `: ${started.deny}` : ': the engine gave its agent no id to guard it by';
    await note($, { at: since, kind: 'stopped', text: `the ${PROFILE_WORDS[profile]} didn't start${why}` });
    return false;
  }
  const run: ResponsibilityRun = {
    id,
    name: profile,
    profile,
    agent,
    since,
    timeoutMs,
    worktrees: [],
    ...(privateNames.length ? { privateNames } : {}),
    ...(why ? { why } : {})
  };
  await update($, runner, (current) => ({ ...current, runs: { ...current.runs, [profile]: run } }));
  // A scouting pass is the scout responsibility's run, so its card and history show it; the refresh is the kernel's.
  if (profile === 'scout') {
    await runCli($, ['responsibility', 'started', 'scout']).catch(() => '');
  }
  return true;
}

// A heartbeat run's end is the band's line: a scouting pass counts its notes; a refresh adds the brain's cards, then
// starts what waited for the fresh brain and the tasks job on it.
async function endHeartbeatRun($: EngineInterface, run: ResponsibilityRun, reason: string, answer: string): Promise<void> {
  const now = await $.clock.now();
  const words = PROFILE_WORDS[run.profile ?? 'brain'];
  const line = closingLine(answer) || 'done';
  const stopped =
    reason === 'timeout'
      ? `the ${words} didn't finish in ${Math.round(run.timeoutMs / MINUTE_MS)}m`
      : `the ${words} stopped (${reason})`;
  if (run.profile === 'scout') {
    const { notesThisWake = 0 } = await read($, beat);
    await note($, reason === 'answer' ? { at: now, kind: 'notes', text: line, sent: notesThisWake } : { at: now, kind: 'stopped', text: stopped });
    // Its outcome is counted, not read from its words: notes sent is a change, none is quiet, a stop is an error.
    const outcome = reason !== 'answer' ? stopped : `${notesThisWake > 0 ? 'changed' : 'quiet'}: ${line}`;
    const seconds = Math.round((now - run.since) / 1000);
    await runCli($, ['responsibility', 'ended', 'scout', `--seconds=${seconds}`], outcome).catch(() => '');
    return;
  }
  await note($, reason === 'answer' ? { at: now, kind: 'refresh', text: line } : { at: now, kind: 'stopped', text: stopped });
  $.clock.after(0, async () => {
    await runCli($, ['heartbeat', 'cards']).catch(() => undefined);
    await recount($);
    armDue($, 0);
    await runOnWake($, 'tasks', true);
  });
}

const NEEDS_A_PERSON =
  "A responsibility run can't wait for a person to approve this. Only its grants are approved for it; name what you needed in your report.";

/** The answer to a dialog a responsibility's run raised, or null when the dialog isn't a run's. */
async function answerForRun(
  $: EngineInterface,
  e: { agent_id?: string; tool_name: string; tool_input: unknown }
): Promise<{ decision: { behavior: 'allow' } | { behavior: 'deny'; message: string } } | null> {
  const verdict = await guardResponsibility($, { agentId: e.agent_id, tool: e.tool_name, input: e.tool_input });
  if (verdict === null) {
    return null;
  }
  if (verdict !== 'engine' && verdict.decision === 'deny') {
    return { decision: { behavior: 'deny', message: verdict.reason ?? NEEDS_A_PERSON } };
  }
  const state = await read($, runner);
  const run = e.agent_id === undefined ? undefined : await runOfAgent($, e.agent_id, state);
  // The heartbeat's own jobs run in its tab, as they always have: their dialogs are the operator's to answer.
  if (run?.profile) {
    return null;
  }
  const agents = state.agents;
  // Yes only for what the agreement itself vouches for: a command the guard passed, the granted draft, and removing
  // its own worktree (the guard checked it is). Any other tool's dialog is a person's to answer, and none is here.
  const granted =
    e.tool_name === agentTool($.plugin.name, 'github_review_draft') &&
    Boolean(run && agents[`${$.plugin.name}:${PREFIX}${run.name}`]?.grants.includes('github_review_draft'));
  const ownTree = e.tool_name === agentTool($.plugin.name, 'remove_worktree');
  return verdict === 'engine' || granted || ownTree ? { decision: { behavior: 'allow' } } : { decision: { behavior: 'deny', message: NEEDS_A_PERSON } };
}

// The tool's answer arrives as JSON text inside the engine's result, so look through strings as well as fields.
const worktreePathIn = (result: unknown): string | null => {
  if (typeof result === 'string') {
    try {
      return worktreePathIn(JSON.parse(result));
    } catch {
      return null;
    }
  }
  if (typeof result !== 'object' || result === null) {
    return null;
  }
  const record = result as Record<string, unknown>;
  return typeof record.worktreePath === 'string'
    ? record.worktreePath
    : (Object.values(record).map(worktreePathIn).find((path) => path !== null) ?? null);
};

/** The runner's own hooks: lineage, worktrees, the report handed back, the run's end, and keeping its agents to itself. */
export function registerResponsibilityHooks(on: On): void {
  // A model never starts or resumes a responsibility; the heartbeat's own spawn runs no hooks of this plugin.
  on('agent.spawn', { subagentType: RESPONSIBILITY_TYPE }, async ($, e, next) =>
    isResponsibilityType($, e.subagentType) ? { deny: STARTED_ONLY_BY_HEARTBEAT } : next(e)
  ).catch(($, e, next) => (next.called ? next(e) : { deny: STARTED_ONLY_BY_HEARTBEAT }));

  // Every agent a run starts, at any depth, joins its lineage, so the guard holds it to the run's agreement.
  on('agent.spawn', { parentAgentId: /./ }, async ($, e, next) => {
    const result = await next(e);
    const parent = typeof e.parentAgentId === 'string' ? e.parentAgentId : undefined;
    const child = typeof result === 'object' && result !== null && 'agentId' in result ? String(result.agentId) : undefined;
    if (parent && child && child !== parent) {
      const owner = await runOfAgent($, parent, await read($, runner));
      if (owner) {
        await update($, runner, (current) => ({ ...current, lineage: { ...current.lineage, [child]: owner.id } }));
      }
    }
    return result;
  }).catch(($, e, next) => next(e));

  on('agent.offer', { agent: RESPONSIBILITY_TYPE }, async ($, e, next) =>
    isResponsibilityType($, e.agent) ? { isOffered: false } : next(e)
  ).catch(($, e, next) => (next.called ? next(e) : { isOffered: false }));

  on('tool.call', { tool: /setup_worktree$/ }, async ($, e, next) => {
    const result = await next(e);
    // Only this plugin's own tool makes a worktree a run may then write in.
    const path = e.tool === agentTool($.plugin.name, 'setup_worktree') ? worktreePathIn(result) : null;
    const run = path && e.agentId !== undefined ? await runOfAgent($, e.agentId, await read($, runner)) : undefined;
    if (run && path) {
      await update($, runner, (current) => withRun(current, run.name, (item) => ({ ...item, worktrees: [...item.worktrees, path] })));
    }
    return result;
  }).catch(($, e, next) => next(e));

  on('tool.call', { tool: /^SubagentHandback$/ }, async ($, e, next) => {
    const result = await next(e);
    const message = 'message' in e && typeof e.message === 'string' ? e.message : '';
    const run = Object.values((await read($, runner)).runs ?? {}).find((item) => item.id === e.agentId);
    if (run && message) {
      await update($, runner, (current) => withRun(current, run.name, (item) => ({ ...item, answer: message })));
    }
    return result;
  }).catch(($, e, next) => next(e));

  // A run nobody watches can't wait on a dialog: its grant and the commands the guard passed are answered yes, the rest no.
  on('classic.PermissionRequest', async ($, e, next) => (await answerForRun($, e)) ?? next(e)).catch(($, e, next) => next(e));

  on('turn.complete', { reason: TURN_REASONS }, async ($, e, next) => {
    const run = Object.values((await read($, runner)).runs ?? {}).find((item) => item.id === e.agentId);
    if (run) {
      const answer = e.reason === 'answer' ? run.answer || e.answer || '' : `The run stopped (${e.reason}).`;
      void finish($, run.id, answer, e.reason);
    }
    return next(e);
  }).catch(($, e, next) => next(e));
}
