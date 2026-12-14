import type { AgentInfo, EngineInterface, On } from 'claude-code';

/**
 * A trail for the one step the heartbeat can't see: a run that ended its turn on agents of its own is held by the
 * engine and woken with their reports, and once that wake went missing. While a run in this tab waits, every turn's
 * start and end, report and delivery is logged to `.state/logs/heartbeat-wake.jsonl`, so the next miss shows where.
 */

const KEPT_LINES = 500;
const TEXT_SHOWN = 200;

// The runs this tab's runner holds as waiting on their agents; a reload starts it empty, as it does the runner's pulse.
const waiting = new Set<string>();

const head = (text: string | undefined): string => (text ?? '').replace(/\s+/g, ' ').slice(0, TEXT_SHOWN);

const agentsShown = (listed: readonly AgentInfo[]) =>
  listed.map((agent) => ({ id: agent.id, parentId: agent.parentId ?? null, status: agent.status, description: agent.description }));

// Appends run one at a time, since the hooks that log fire together (a report, its delivery, the turn it wakes).
let appending: Promise<void> = Promise.resolve();

/** Appends one event to the trail, keeping its newest lines; a write that fails is dropped, never the hook it rides on. */
function logWake($: EngineInterface, event: string, fields: Record<string, unknown>): Promise<void> {
  appending = appending.then(() => append($, event, fields));
  return appending;
}

async function append($: EngineInterface, event: string, fields: Record<string, unknown>): Promise<void> {
  try {
    const [root, now] = await Promise.all([$.session.root(), $.clock.now()]);
    const path = `${root}/.state/logs/heartbeat-wake.jsonl`;
    // A trail that can't be read is left as it is, never replaced by this one line.
    const before = (await $.fs.exists(path)) ? (await $.fs.read(path)).split('\n').filter(Boolean) : [];
    const line = JSON.stringify({ at: new Date(now).toISOString(), event, ...fields });
    await $.fs.write(path, `${[...before, line].slice(-KEPT_LINES).join('\n')}\n`);
  } catch {
    // The trail is a diagnostic: losing a line never stops the turn it describes.
  }
}

/** The runner holds `runAgent` as waiting on its own agents: logs what each is doing, and starts the trail. */
export async function openTrail($: EngineInterface, runAgent: string, answer: string): Promise<void> {
  waiting.add(runAgent);
  await logWake($, 'wait', { run: runAgent, answer: head(answer), agents: agentsShown(await $.agent.list().catch(() => [])) });
}

/** The runner recorded `runAgent`'s end: logs it if it had waited, and closes its trail. */
export async function closeTrail($: EngineInterface, runAgent: string, reason: string): Promise<void> {
  if (waiting.delete(runAgent)) {
    await logWake($, 'end', { run: runAgent, reason });
  }
}

export function registerWakeLog(on: On): void {
  on('turn.start', { agentId: /./ }, async ($, e, next) => {
    if (e.agentId !== undefined && waiting.has(e.agentId)) {
      await logWake($, 'woken', { run: e.agentId, text: head(e.text) });
    }
    return next(e);
  }).catch(($, e, next) => next(e));

  on('turn.complete', { agentId: /./ }, async ($, e, next) => {
    if (waiting.size > 0 && e.agentId !== undefined && !waiting.has(e.agentId)) {
      await logWake($, 'turn-end', { agentId: e.agentId, reason: e.reason, answer: head(e.answer) });
    }
    return next(e);
  }).catch(($, e, next) => next(e));

  on('agent.report', { subagentType: /./ }, async ($, e, next) => {
    const result = await next(e);
    if (waiting.size > 0) {
      await logWake($, 'report', { agentId: e.agentId, type: e.subagentType, result: 'consumed' in result ? 'consumed' : 'delivered' });
    }
    return result;
  }).catch(($, e, next) => next(e));

  on('session.receive', async ($, e, next) => {
    if (waiting.size > 0) {
      await logWake($, 'receive', { origin: e.origin.kind, agentId: e.agentId ?? null, text: head(e.text) });
    }
    return next(e);
  }).catch(($, e, next) => next(e));

  on('prompt.submit', { origin: { kind: 'task-notification' } }, async ($, e, next) => {
    if (waiting.size > 0) {
      await logWake($, 'notice', { text: head(e.text) });
    }
    return next(e);
  }).catch(($, e, next) => next(e));
}
