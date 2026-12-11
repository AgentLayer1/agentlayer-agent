import { atom, read } from 'claude-code';
import type { EngineInterface, On } from 'claude-code';

import { HEARTBEAT_FEATURE } from '../shared/catalog';
import { errorText } from '../shared/cli';
import { brainRefreshAgent, homeLensAgent, scoutAgent } from './agents';
import {
  HEARTBEAT_AT_END,
  MESSAGE_AT_END,
  MESSAGE_CHOICES,
  decisionInDraft,
  heartbeatInDraft,
  noticeText,
  notesSent,
  parseDecision,
  type Decision
} from './beat';
import { runCli } from './clock';
import { bandText, parseAsk, parseView, type HeartbeatAsk, type JobVerb } from './contract';
import { isHeartbeatType, isResponsibilityType, registerGuard } from './guard';
import { acquire, dashboardLink, ensurePulse, heldToken, localZone, pulse, release, removeLock, roleOf, registerRunner } from './runner';

// The engine reads an atom only through a handle declared in the file that reads it; runner.ts names this same atom.
const tab = atom({ plugin: 'agentlayer', key: 'heartbeat' } as const, { token: '', role: 'none', answer: null, pulsedAt: 0 });

const USAGE = `Usage: /message <${MESSAGE_CHOICES.join('|')}> <id> [--workspace=<id>]`;
const AGENT_REFUSED =
  "Only the heartbeat starts its agents, on a task its code writes; a prompt a model wrote could carry the home's private facts to the web.";
const REPORT_KEPT = "A heartbeat agent's work is in Proposals, the notes and the brain; its report stays out of this conversation.";

async function said($: EngineInterface, args: readonly string[]): Promise<string> {
  return runCli($, args).then((stdout) => stdout.trim(), errorText);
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

// `/heartbeat now` and `/heartbeat scout` are events in the inbox, so they work from any tab; the runner's own takes
// them at once.
async function emit($: EngineInterface, kind: 'wake' | 'scout'): Promise<string> {
  const text = await said($, ['heartbeat', 'emit', kind]);
  if ((await roleOf($)) === 'runner') {
    $.clock.after(0, () => void pulse($));
  }
  return text;
}

// A job's run, pause or resume is the CLI's, so it works from any tab; a run asked in the runner's own is taken at once.
async function job($: EngineInterface, verb: JobVerb, name: string): Promise<string> {
  const text = await said($, ['responsibility', verb, name]);
  if (verb === 'run' && (await roleOf($)) === 'runner') {
    $.clock.after(0, () => void pulse($));
  }
  return text;
}

async function heartbeat($: EngineInterface, ask: HeartbeatAsk): Promise<string> {
  if (ask.kind === 'job') {
    return job($, ask.verb, ask.job);
  }
  if (ask.kind === 'now') {
    return emit($, 'wake');
  }
  if (ask.kind === 'scout') {
    return emit($, 'scout');
  }
  if (ask.kind === 'off') {
    return release($);
  }
  if (ask.kind === 'unknown') {
    return `${ask.why} /heartbeat takes an interval (15m, 2h), off, now, scout, or run, pause or resume and a job's name.`;
  }
  return acquire($, ask.every);
}

async function heartbeatCommand($: EngineInterface, args: string): Promise<string> {
  await heldToken($);
  const text = await heartbeat($, parseAsk(args));
  await ensurePulse($);
  return text;
}

// A heartbeat agent's report, and a responsibility's, stays out of the conversation: theirs is in Proposals, the notes,
// the brain, or the job's own reports and state.
const keptOut = ($: EngineInterface, type: string): boolean => isHeartbeatType($, type) || isResponsibilityType($, type);

// Spelled out so the host lists the matcher; `isHeartbeatType` holds it to the registered names.
const HEARTBEAT_TYPE = /:(scout|home-lens|brain-refresh)$/;

export const registerHeartbeat = (on: On): void => {
  registerGuard(on);
  registerRunner(on);

  on('session.start', { isInteractive: true }, async ($, e, next) => {
    await Promise.all(HEARTBEAT_FEATURE.commands.map((command) => $.command.register(command)));
    // An agent that couldn't be registered fails to spawn; the tick ends that run as lost.
    const plugin = $.plugin.name;
    await Promise.all(
      [scoutAgent(plugin), homeLensAgent(plugin), brainRefreshAgent(plugin)].map((agent) =>
        $.agent.register(agent).catch(() => undefined)
      )
    );
    return next(e);
  });

  // A /clear or a /resume keeps this process, and with it the lock; only leaving gives it up. The bound on this hook is
  // too short for a tick, so the next tick anywhere records this tab's runs as stopped.
  on('session.end', { reason: ['prompt_input_exit', 'logout', 'other', 'unload'] }, async ($, e, next) => {
    if ((await roleOf($)) === 'runner') {
      await removeLock($).catch(() => undefined);
    }
    return next(e);
  });

  on('command.run', { command: 'message' }, async ($, e) => {
    const decision = parseDecision(e.args);
    return { text: decision ? await decide($, decision) : USAGE };
  });

  on('command.run', { command: 'heartbeat' }, async ($, e) => ({ text: await heartbeatCommand($, e.args) }));

  // A note the session sends lands in its scrollback as a notice the model never reads.
  on('tool.call', { tool: /__note_add$/ }, async ($, e, next) => {
    const result = await next(e);
    const sent = notesSent(result.text ?? '');
    if (sent?.notes.length) {
      await Promise.all(
        sent.notes.map((item) => $.session.append({ message: { type: 'system', content: [{ type: 'text', text: noticeText(item) }] } }))
      );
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

  // A run's report never reaches a conversation, so it starts no turn there: its work is in Proposals, the notes, the
  // brain and the job's own record.
  on('agent.report', async ($, e, next) => (keptOut($, e.subagentType) ? { consumed: REPORT_KEPT } : next(e))).catch(
    ($, e, next) => (next.called || !keptOut($, e.subagentType) ? next(e) : { consumed: REPORT_KEPT })
  );

  // The runner tab's one line: what runs, what's next, what waits on the operator, and the dashboard. Drawing it is
  // also where a dropped pulse is noticed.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e);
    const [{ role }, now, root] = await Promise.all([read($, tab), $.clock.now(), $.session.root()]);
    const current = role === 'none' ? await roleOf($) : role;
    if (current === 'none' || e.props.hasSurvey) {
      return below;
    }
    await ensurePulse($);
    const view = parseView(await $.fs.read(`${root}/.state/cache/heartbeat.json`).catch(() => ''));
    const { Box, Text, Link } = $.ui.resolve(e);
    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text color={current === 'stood-down' ? 'yellow' : 'magenta'}>{bandText(view, current === 'stood-down', now, localZone())}</Text>
          <Text dimColor>·</Text>
          <Link href={dashboardLink(root)} label="open ↗" />
        </Box>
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

  // The same for a job's Run now, Pause or Resume, and for now and scout: the command runs and the draft goes back.
  on('prompt.submit', { text: HEARTBEAT_AT_END }, async ($, e, next) => {
    const found = e.command ? null : heartbeatInDraft(e.text);
    return found ? dropped($, await heartbeatCommand($, found.args), found.draft) : next(e);
  });
};
