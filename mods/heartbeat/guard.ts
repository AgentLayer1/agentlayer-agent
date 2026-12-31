import type { AgentInfo, EngineInterface, On } from 'claude-code';

import { carriesEmail, carriesPrivateName } from '../shared/private-names';
import { HEARTBEAT_AGENTS, SCOUT } from './agents';
import { ENGINE_TOOLS, agentTool, isInside, leavesMachine } from './beat';
import { SHELL } from './contract';
import type { GuardState, Run, RunKind } from '../types';
import { guardState, lockIsOurs, placeAgent, placedRuns, rememberEnded, rememberLineage, roleOf } from './runner';

/**
 * The guard over every run the runner started and everything those runs start: each held to the policy the tick's
 * answer carries, and to the runner lock still being this tab's. It is the only thing that stops an agent, since the
 * engine has no way to.
 */

const PREFIX = 'resp-';
// How many agents deep a run's lineage is followed through the engine's own list.
const MAX_LINEAGE = 8;
const NOT_OWN_TOOL = 'A responsibility runs only the tools its agreement allows.';
const ENDED_RUN = 'This responsibility run has ended.';
const LOCK_LOST = "This tab no longer holds the heartbeat's runner lock, so the runs it started stop here.";
const TIMED_OUT = 'This responsibility run is past its deadline, so it has timed out.';
const WRITE_OUTSIDE = 'A responsibility writes only to its reports and scratch folders, never into a .git folder.';
const COMMAND_REFUSED =
  'A responsibility runs only the shell commands its agreement names, one at a time (no ; && | or redirects), plus git that reads; it never changes a repository. Put a pattern in single quotes: \\, $ or ` inside double quotes is refused.';
const STARTED_ONLY_BY_HEARTBEAT = 'Only the heartbeat starts a responsibility, on the task its code writes.';
const NOT_OWN_NAME = 'A responsibility proposes under its own name.';
const HOST_TOOL_WRITES = "A responsibility's host tools only read; its writes go through Write and Edit, inside its own folders.";
const OWN_TOOLS_ONLY = 'A heartbeat agent runs its own tools only.';
const NO_EMAIL = "The scout's searches and fetches never carry an email address.";
const NO_PRIVATE_NAME = "The scout's searches and fetches never carry a name from the operator's private folders.";
const HOME_ONLY = 'The brain refresh writes inside the home only.';
const NO_SHELL = 'A heartbeat agent without a shell runs no shell command.';
const NEEDS_A_PERSON = "A responsibility run can't wait for a person to approve this; name what you needed in your report.";

type Verdict = { decision: 'allow' | 'deny'; reason?: string };
const allow: Verdict = { decision: 'allow' };
const deny = (reason: string): Verdict => ({ decision: 'deny', reason });

export function isResponsibilityType($: EngineInterface, type: string | undefined): boolean {
  return typeof type === 'string' && type.startsWith(`${$.plugin.name}:${PREFIX}`);
}

export function isHeartbeatType($: EngineInterface, type: string): boolean {
  return HEARTBEAT_AGENTS.some((name) => type === `${$.plugin.name}:${name}`);
}

// Spelled out so the host lists the matcher; `isResponsibilityType` holds it to this plugin's own agents.
const RESPONSIBILITY_TYPE = /:resp-[a-z0-9-]+$/;

const textField = (value: unknown, key: string): string | undefined => {
  const field: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
  return typeof field === 'string' ? field : undefined;
};

const commandOf = (input: unknown): string => (textField(input, 'command') ?? '').trim();

const pathOf = (input: unknown): string => textField(input, 'file_path') ?? '';

// Git runs in one shape only, judged on the words the shell passes, never on the text: a read in a named repo. Reads
// write no ref, index or tree; the options that would write a file or run a program from a repo's config are refused
// whatever the subcommand.
const READ_VERBS: readonly string[] = ['log', 'diff', 'show', 'blame', 'status', 'merge-base', 'rev-parse', 'rev-list', 'range-diff', 'ls-files'];
const WRITING_OPTION = /^--(output|no-index|ext-diff|textconv)\b/;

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
 * parent the engine lists (a child can act before its spawn hook recorded it). `ended` for a child that first acts
 * after its run ended, since it belongs to that run; undefined for anyone else's agent.
 */
async function runOfAgent($: EngineInterface, agentId: string, runs: readonly Run[], state: GuardState): Promise<Run | 'ended' | undefined> {
  const byAgent = (id: string | undefined): Run | undefined => (id === undefined ? undefined : runs.find((run) => run.agentId === id));
  const known = byAgent(agentId) ?? byAgent(state.lineage[agentId]);
  if (known || (runs.length === 0 && state.ended.length === 0)) {
    return known;
  }
  const parents = new Map((await $.agent.list().catch(() => [])).map((agent) => [agent.id, agent.parentId]));
  const climb = (id: string | undefined, depth: number): Run | 'ended' | undefined =>
    id === undefined || depth >= MAX_LINEAGE
      ? undefined
      : state.ended.includes(id)
        ? 'ended'
        : (byAgent(id) ?? byAgent(state.lineage[id]) ?? climb(parents.get(id), depth + 1));
  const owner = climb(parents.get(agentId), 0);
  if (owner === 'ended') {
    return owner;
  }
  const root = owner?.agentId;
  if (root !== undefined) {
    await rememberLineage($, agentId, root);
  }
  return owner;
}

const heldRun = (found: Run | 'ended' | undefined): Run | undefined => (found === 'ended' ? undefined : found);

/**
 * A heartbeat or responsibility agent, or one it started, that the runner holds no record of: its spawn hasn't been
 * attached yet, this tab stood down, or a reload and a /clear both lost the record while it ran.
 */
function isOrphanedRun($: EngineInterface, agentId: string, listed: readonly AgentInfo[]): boolean {
  const agents = new Map(listed.map((agent) => [agent.id, agent]));
  const climb = (id: string | undefined, depth: number): boolean => {
    const agent = id === undefined || depth >= MAX_LINEAGE ? undefined : agents.get(id);
    return agent !== undefined && (isResponsibilityType($, agent.type) || isHeartbeatType($, agent.type) || climb(agent.parentId, depth + 1));
  };
  return climb(agentId, 0);
}

/**
 * An agreement's run: its tools only (the host's must only read), its writes inside its own folders through any link and
 * never into git's own files, its shell commands by declared prefix or git that reads, one at a time, and proposals
 * under its own name.
 */
async function guardAgreement($: EngineInterface, run: Run, tool: string, input: unknown, isReadOnly: boolean): Promise<Verdict | 'engine'> {
  const { policy } = run;
  if (![...policy.tools, ...ENGINE_TOOLS].includes(tool)) {
    return deny(NOT_OWN_TOOL);
  }
  if (tool === 'Write' || tool === 'Edit') {
    const path = pathOf(input);
    const target = await placed($, path);
    const inside = target !== undefined && ![path, target].some((item) => DOT_GIT.test(item)) && (await landsInside($, target, policy.writes));
    return inside ? allow : deny(WRITE_OUTSIDE);
  }
  if (tool === 'Bash') {
    const command = commandOf(input);
    if (chains(command)) {
      return deny(COMMAND_REFUSED);
    }
    const words = wordsOf(command);
    const [program, flag, repo = '', verb = '', next = ''] = words;
    const reading =
      program === 'git' &&
      flag === '-C' &&
      repo !== '' &&
      (READ_VERBS.includes(verb) || (verb === 'worktree' && next === 'list')) &&
      !words.some((word) => WRITING_OPTION.test(word));
    // A declared command never names git: git only reads.
    const declared =
      program !== 'git' &&
      policy.commands.some((prefix) => {
        const declaredWords = wordsOf(prefix);
        return declaredWords.length > 0 && declaredWords.every((word, index) => words[index] === word);
      });
    return reading || declared ? 'engine' : deny(COMMAND_REFUSED);
  }
  // A card's badge says which responsibility stands behind it, so a run proposes and retires under its own name only.
  const name = policy.proposesAs ?? run.job;
  if (tool === agentTool($.plugin.name, 'proposal_add') && textField(input, 'responsibility') !== name) {
    return deny(`${NOT_OWN_NAME} Pass responsibility: "${name}".`);
  }
  const steers = tool.startsWith('mcp__') || FLOW_TOOLS.includes(tool) || ENGINE_TOOLS.includes(tool);
  return steers || isReadOnly ? allow : deny(HOST_TOOL_WRITES);
}

/**
 * The heartbeat's own runs (the brain refresh, the scouts): each agent its own tools; the scout's calls that leave the
 * machine never carry an email or a private name; writes land inside the home, and a shell keeps the engine's own check.
 */
async function guardBuiltIn($: EngineInterface, run: Run, tool: string, input: unknown): Promise<Verdict | 'engine'> {
  const { policy } = run;
  if (![...policy.tools, ...ENGINE_TOOLS].includes(tool)) {
    return deny(OWN_TOOLS_ONLY);
  }
  // Keyed on the agent, so a scout run whose policy lost its names still never sends an email off the machine.
  const scout = run.agent.type === `${$.plugin.name}:${SCOUT}` || policy.privateNames !== undefined;
  const outbound = scout && leavesMachine($.plugin.name, tool);
  if (outbound && carriesEmail(input)) {
    return deny(NO_EMAIL);
  }
  if (outbound && carriesPrivateName(input, policy.privateNames ?? [])) {
    return deny(NO_PRIVATE_NAME);
  }
  if ((tool === 'Edit' || tool === 'Write') && !(await landsInside($, pathOf(input), policy.writes))) {
    return deny(HOME_ONLY);
  }
  if (tool === 'Bash') {
    return policy.shell === SHELL.engine ? 'engine' : deny(NO_SHELL);
  }
  return allow;
}

interface Judged {
  verdict: Verdict | 'engine';
  run?: Run;
}

/**
 * A heartbeat agent no run holds: a run's own agent that acts before its spawn's answer attached it is placed by its
 * description and type, and any other has ended; a tab that isn't the runner holds no runs at all. Null for an agent
 * that is no run's.
 */
async function placeUnheld($: EngineInterface, agentId: string): Promise<Run | Verdict | null> {
  const listed = await $.agent.list().catch(() => []);
  if (!isOrphanedRun($, agentId, listed)) {
    return null;
  }
  if ((await roleOf($)) !== 'runner') {
    return deny(LOCK_LOST);
  }
  const agent = listed.find((item) => item.id === agentId);
  const run = agent === undefined ? undefined : await placeAgent($, agent);
  if (run) {
    return run;
  }
  await rememberEnded($, agentId);
  return deny(ENDED_RUN);
}

// An agreement's runs (an agent job's and the tasks job's) are held to their agreement; the heartbeat's own to theirs.
const AGREEMENT_KINDS: readonly RunKind[] = ['agent', 'tasks'];

/**
 * The guard for a run's agent and everything it started: nothing once its run has ended, passed its deadline, or this
 * tab lost the runner lock, nothing for an agent of the heartbeat's that no run explains, and otherwise its run's
 * policy, with the run it judged by. Returns null for a call that isn't a run's.
 */
async function guardResponsibility(
  $: EngineInterface,
  e: { agentId?: string; tool: string; input: unknown; isReadOnly?: true }
): Promise<Judged | null> {
  if (e.agentId === undefined) {
    return null;
  }
  const state = await guardState($);
  if (state.ended.includes(e.agentId)) {
    return { verdict: deny(ENDED_RUN) };
  }
  const found = await runOfAgent($, e.agentId, await placedRuns($), state);
  if (found === 'ended') {
    await rememberEnded($, e.agentId);
    return { verdict: deny(ENDED_RUN) };
  }
  const run = found ?? (await placeUnheld($, e.agentId));
  if (run === null) {
    return null;
  }
  if ('decision' in run) {
    return { verdict: run };
  }
  // The tick ends a run past its deadline on its own, possibly before this tab's answer drops it.
  if (!((await $.clock.now()) <= Date.parse(run.deadlineAt))) {
    return { verdict: deny(TIMED_OUT), run };
  }
  if (!(await lockIsOurs($))) {
    return { verdict: deny(LOCK_LOST), run };
  }
  const tool = String(e.tool);
  const verdict = AGREEMENT_KINDS.includes(run.kind)
    ? await guardAgreement($, run, tool, e.input, e.isReadOnly === true)
    : await guardBuiltIn($, run, tool, e.input);
  return { verdict, run };
}

/** The answer to a dialog a run raised, or null when the dialog isn't a run's or its run's dialogs are the operator's. */
async function answerForRun(
  $: EngineInterface,
  e: { agent_id?: string; tool_name: string; tool_input: unknown }
): Promise<{ decision: { behavior: 'allow' } | { behavior: 'deny'; message: string } } | null> {
  const judged = await guardResponsibility($, { agentId: e.agent_id, tool: e.tool_name, input: e.tool_input });
  if (judged === null) {
    return null;
  }
  const { verdict, run } = judged;
  if (verdict !== 'engine' && verdict.decision === 'deny') {
    return { decision: { behavior: 'deny', message: verdict.reason ?? NEEDS_A_PERSON } };
  }
  // The heartbeat's own jobs run in its tab, as they always have: their dialogs are the operator's to answer.
  if (!run?.policy.answersDialogs) {
    return null;
  }
  // Yes only for a command the guard passed, which the agreement itself names. Any other dialog is a person's to answer,
  // and none is here.
  return verdict === 'engine' ? { decision: { behavior: 'allow' } } : { decision: { behavior: 'deny', message: NEEDS_A_PERSON } };
}

/** The guard's hooks: lineage, its dialogs, every tool check, and its agents kept to itself. */
export function registerGuard(on: On): void {
  // A model never starts or resumes a responsibility; the heartbeat's own spawn runs no hooks of this plugin.
  on('agent.spawn', { subagentType: RESPONSIBILITY_TYPE }, async ($, e, next) =>
    isResponsibilityType($, e.subagentType) ? { deny: STARTED_ONLY_BY_HEARTBEAT } : next(e)
  ).catch(($, e, next) => (next.called ? next(e) : { deny: STARTED_ONLY_BY_HEARTBEAT }));

  // Every agent a run starts, at any depth, joins its lineage, so the guard holds it to the run's policy.
  on('agent.spawn', { parentAgentId: /./ }, async ($, e, next) => {
    const result = await next(e);
    const parent = typeof e.parentAgentId === 'string' ? e.parentAgentId : undefined;
    const child = typeof result === 'object' && result !== null && 'agentId' in result ? String(result.agentId) : undefined;
    if (parent && child && child !== parent) {
      const owner = heldRun(await runOfAgent($, parent, await placedRuns($), await guardState($)))?.agentId;
      if (owner !== undefined) {
        await rememberLineage($, child, owner);
      }
    }
    return result;
  }).catch(($, e, next) => next(e));

  on('agent.offer', { agent: RESPONSIBILITY_TYPE }, async ($, e, next) =>
    isResponsibilityType($, e.agent) ? { isOffered: false } : next(e)
  ).catch(($, e, next) => (next.called ? next(e) : { isOffered: false }));

  // A run nobody watches can't wait on a dialog: the commands the guard passed are answered yes, the rest no.
  on('classic.PermissionRequest', async ($, e, next) => (await answerForRun($, e)) ?? next(e)).catch(($, e, next) => next(e));

  // Every run is held to its policy by the guard; a call it hands on, and anyone else's, keeps the engine's own check.
  // A failure here leaves the call to that check.
  on('tool.check', async ($, e, next) => {
    const judged = await guardResponsibility($, e);
    return judged && judged.verdict !== 'engine' ? judged.verdict : next(e);
  }).catch(($, e, next) => next(e));
}
