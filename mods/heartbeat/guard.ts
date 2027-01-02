import type { AgentInfo, EngineInterface, On } from 'claude-code';

import type { GuardState, Run } from '../types';
import { HEARTBEAT_AGENTS } from './agents';
import { deny, judge, type Ruling, type Verdict } from './policy';
import { guardState, lockIsOurs, placeAgent, placedRuns, rememberEnded, rememberLineage, roleOf } from './runner';

/**
 * The guard over every run the runner started and everything those runs start: each held to the policy the tick's
 * answer carries (policy.ts says what that allows), and to the runner lock still being this tab's. It is the only thing
 * that stops an agent, since the engine has no way to.
 */

const PREFIX = 'resp-';
// How many agents deep a run's lineage is followed through the engine's own list.
const MAX_LINEAGE = 8;
const ENDED_RUN = 'This responsibility run has ended.';
const LOCK_LOST = "This tab no longer holds the heartbeat's runner lock, so the runs it started stop here.";
const TIMED_OUT = 'This responsibility run is past its deadline, so it has timed out.';
const STARTED_ONLY_BY_HEARTBEAT = 'Only the heartbeat starts a responsibility, on the task its code writes.';
const NEEDS_A_PERSON = "A responsibility run can't wait for a person to approve this; name what you needed in your report.";

export function isResponsibilityType($: EngineInterface, type: string | undefined): boolean {
  return typeof type === 'string' && type.startsWith(`${$.plugin.name}:${PREFIX}`);
}

export function isHeartbeatType($: EngineInterface, type: string): boolean {
  return HEARTBEAT_AGENTS.some((name) => type === `${$.plugin.name}:${name}`);
}

// Spelled out so the host lists the matcher; `isResponsibilityType` holds it to this plugin's own agents.
const RESPONSIBILITY_TYPE = /:resp-[a-z0-9-]+$/;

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

interface Judged {
  verdict: Ruling;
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
  const verdict = await judge(
    run,
    { tool: String(e.tool), input: e.input, isReadOnly: e.isReadOnly === true },
    {
      plugin: $.plugin.name,
      home: await $.session.root(),
      // The engine answers a refused look with no realPath and rejects only for a path that isn't there.
      look: (path) => $.fs.stat(path, { resolve: true }).catch(() => undefined)
    }
  );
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
    return { decision: { behavior: 'deny', message: verdict.reason } };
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
