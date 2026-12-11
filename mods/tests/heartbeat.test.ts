import { describe, expect, mock, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';
import type { On } from 'claude-code';

import {
  brainRefreshTools,
  eventView,
  homeLensTools,
  isInside,
  nextWake,
  parseBrief,
  parseRunBrief,
  newestStamp,
  leavesMachine,
  scoutTools,
  workspaceTitles
} from '../heartbeat/beat';
import { brainRefreshAgent, homeLensAgent, scoutAgent } from '../heartbeat/agents';
import { carriesEmail, carriesPrivateName, privateNames } from '../shared/private-names';
import { AGENT, BAND_PROPS, HOME, NOW, PLUGIN, fakeHost, machine, run } from './fake-host';
import type { FakeHost } from './fake-host';

const MINUTE = 60_000;
const TASKS_ID = 'Responsibility: tasks';
const REFRESH_ID = 'Refresh the brain';
const HOME_ID = 'Scout the home for notes';
const SCOUT_ID = 'Scout the web for notes';
const TASKS = 'tasks';
const REFRESH = 'refresh';
const QUIET = 'Nothing new worth proposing.';

const heartbeatHost = (on: On, heartbeat: FakeHost['status']['heartbeat'] = null) => {
  const host = fakeHost(on, machine({ status: { showing: 0, heartbeat } }));
  const submitted: string[] = [];
  const filled: string[] = [];
  on('prompt.submit', (_$, e) => {
    submitted.push(e.text);
    return { text: e.text };
  });
  on('prompt.fill', (_$, e) => {
    filled.push(e.text);
    return { isFilled: true, text: e.text, cursor: e.text.length };
  });
  on('turn.start', (_$, e) => ({ turnId: e.turnId }));
  return { host, submitted, filled };
};

const start = async ($: Engine, host: FakeHost) => {
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true });
  await host.clock.advance(0);
};

// The token /heartbeat binds with: the conversation id and the clock when it was first chosen.
const TOKEN = `session-1@${NOW.toString(36)}`;

// The runs the heartbeat started, by kind: the tasks job, a brain refresh, or a scouting agent by its description.
const runsOf = (host: FakeHost): string[] =>
  host.spawned.map(({ description }) => (description === TASKS_ID ? TASKS : description === REFRESH_ID ? REFRESH : description));

// A run's end as the engine reports it, from that run's own loop; with no agent id, a turn in the conversation itself.
const ended = ($: Engine, answer: string, agentId: string | undefined = TASKS_ID, reason: 'answer' | 'error' = 'answer') =>
  $.turn.complete({ answer, durationMs: 0, isAborted: false, turnId: 't1', reason, ...(agentId ? { agentId } : {}) });

// A session that ran /heartbeat, so it is the heartbeat from the clock's current time; the wake it takes at once has
// ended quietly and is left out of what the test then counts.
const bound = async ($: Engine, on: On, every = '') => {
  const context = heartbeatHost(on);
  await start($, context.host);
  await run($, 'heartbeat', every);
  await context.host.clock.settle();
  await ended($, QUIET);
  await context.host.clock.settle();
  context.host.spawned.length = 0;
  context.host.commands.length = 0;
  context.host.commandArgs.length = 0;
  return context;
};

const heartbeatCalls = (host: FakeHost) => cliCalls(host).filter((args) => args.startsWith('heartbeat ') && !args.startsWith('heartbeat status') && !args.startsWith('heartbeat brief'));

const cliCalls = (host: FakeHost) => host.argv.map((argv) => argv.slice(2).join(' ')).filter((args) => /^(proposals|heartbeat|messages|responsibility) /.test(args));

const drawnBand = async ($: Engine) =>
  (await (await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS })).findAll({ type: 'Text' }))
    .map((element) => element.text)
    .join('|');

// When the band last redrew, held by the test so a wake from sleep can be made by moving it back.
const redrawState = (on: On) => {
  const cell = { value: 0, version: 0 };
  on('state.get', { plugin: PLUGIN, key: 'heartbeatRedraw' }, () => ({ value: { ...cell } }));
  on('state.set', { plugin: PLUGIN, key: 'heartbeatRedraw' }, (_$, e) => {
    cell.value = typeof e.value === 'number' ? e.value : 0;
    cell.version += 1;
    return { value: { isSet: true as const, version: cell.version } };
  });
  return { set: (value: number) => Object.assign(cell, { value, version: cell.version + 1 }) };
};

// The heartbeat's session state, held by the test so it can empty it as a /clear does or move a value in it.
const heartbeatState = (on: On) => {
  const cell: { value: unknown; version: number } = { value: undefined, version: 0 };
  const put = (value: unknown) => {
    cell.value = value;
    cell.version += 1;
  };
  on('state.get', { plugin: PLUGIN, key: 'heartbeat' }, () => ({ value: { ...cell } }));
  on('state.set', { plugin: PLUGIN, key: 'heartbeat' }, (_$, e) => {
    if (e.ifVersion !== undefined && e.ifVersion !== cell.version) {
      return { value: { isSet: false as const, version: cell.version } };
    }
    put(e.value);
    return { value: { isSet: true as const, version: cell.version } };
  });
  return {
    empty: () => put(undefined),
    patch: (change: Record<string, unknown>) => put({ ...(typeof cell.value === 'object' ? cell.value : {}), ...change })
  };
};

describe('the heartbeat', () => {
  test('/message decides a proposal through the CLI with no model turn', async ($, on) => {
    const { host } = heartbeatHost(on);
    const { text } = await run($, 'message', 'start p-1');
    expect(text).toBe('ran messages decide start p-1');
    expect(host.argv.at(-1)?.slice(2)).toEqual(['messages', 'decide', 'start', 'p-1']);
    expect(host.cwd.at(-1)).toBe(HOME);
  });

  test('/message without a choice and an id prints usage and decides nothing', async ($, on) => {
    const { host } = heartbeatHost(on);
    expect((await run($, 'message', 'maybe p-1')).text).toBe('Usage: /message <start|later|dismiss> <id> [--workspace=<id>]');
    expect(cliCalls(host)).toEqual([]);
  });

  test('every choice on any message goes to the CLI as it is, which finds the message by its id', async ($, on) => {
    const { host } = heartbeatHost(on);
    await run($, 'message', 'dismiss p-1');
    await run($, 'message', 'start n-2 --workspace=W-4');
    expect(host.argv.slice(-2).map((argv) => argv.slice(2).join(' '))).toEqual([
      'messages decide dismiss p-1',
      'messages decide start n-2 --workspace=W-4'
    ]);
  });

  test('a decision typed after a half-written prompt runs, never reaches the model, and gives the draft back', async ($, on) => {
    const { host, submitted, filled } = heartbeatHost(on);
    const result = await $.prompt.submit({ text: 'hello there/message dismiss p-2' });
    await host.clock.settle();
    expect(result).toEqual({ drop: 'ran messages decide dismiss p-2' });
    expect(submitted).toEqual([]);
    expect(filled).toEqual(['hello there']);
  });

  test('a Start the sidebar placed carries its workspace to the CLI, typed or after a draft', async ($, on) => {
    const { host, filled } = heartbeatHost(on);
    await run($, 'message', 'start p-1 --workspace=W-9');
    expect(host.argv.at(-1)?.slice(2)).toEqual(['messages', 'decide', 'start', 'p-1', '--workspace=W-9']);
    await $.prompt.submit({ text: 'half a thought/message start p-2 --workspace=W-3' });
    await host.clock.settle();
    expect(host.argv.at(-1)?.slice(2)).toEqual(['messages', 'decide', 'start', 'p-2', '--workspace=W-3']);
    expect(filled).toEqual(['half a thought']);
  });

  test('the workspace titles cmux lists reach the tasks run; a path-only title names no kind of work', () => {
    const listed = [
      '  workspace:1  …/Documents/Agents/Nova',
      '* workspace:2  Agent Nova  [selected]',
      '  workspace:3  Code Reviews',
      '  workspace:4  Compliance & KYC',
      '  workspace:5  iOS/Mac release'
    ].join('\n');
    expect(workspaceTitles(listed)).toEqual(['Agent Nova', 'Code Reviews', 'Compliance & KYC', 'iOS/Mac release']);
    expect(workspaceTitles('{"ok":true}')).toEqual([]);
  });

  test('a word typed after a decision is not taken for a workspace, so the prompt reaches the model', async ($, on) => {
    const { host, submitted } = heartbeatHost(on);
    await $.prompt.submit({ text: 'why did /message start p-1 now' });
    expect(submitted).toEqual(['why did /message start p-1 now']);
    expect(cliCalls(host)).toEqual([]);
    expect((await run($, 'message', 'start p-1 now')).text).toStartWith('Usage:');
  });

  test('an ordinary prompt passes through untouched', async ($, on) => {
    const { submitted } = heartbeatHost(on);
    await $.prompt.submit({ text: 'what should I propose next?' });
    expect(submitted).toEqual(['what should I propose next?']);
  });

  test('/heartbeat makes this session the heartbeat by its token, at an interval when one is given', async ($, on) => {
    const { host } = heartbeatHost(on);
    await run($, 'heartbeat');
    await run($, 'heartbeat', '15 mins');
    await run($, 'heartbeat', 'off');
    expect(heartbeatCalls(host)).toEqual([
      `heartbeat bind --owner=${TOKEN}`,
      `heartbeat bind --owner=${TOKEN} --every=15 mins`,
      'heartbeat off'
    ]);
  });

  test('a session that never ran /heartbeat starts without reading the proposals', async ($, on) => {
    const { host } = heartbeatHost(on, { owner: 'session-9@other', everyMinutes: 55 });
    await start($, host);
    expect(cliCalls(host)).toEqual([]);
  });

  test('/heartbeat looks for proposals at once, then on its interval, at any hour', async ($, on) => {
    const { host } = heartbeatHost(on);
    await host.clock.set(Date.parse('2026-03-11T02:10:00+08:00'));
    await start($, host);
    expect((await run($, 'heartbeat')).text).toEndWith(' Looking at the tasks now.');
    await host.clock.settle();
    expect(runsOf(host)).toEqual([TASKS]);
    await ended($, QUIET);
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS, TASKS]);
  });

  test('/heartbeat with the brain due for a refresh refreshes it first, then looks at the tasks', async ($, on) => {
    const { host } = heartbeatHost(on);
    host.status.refreshDue = true;
    host.status.refreshWhy = '1 inbox capture';
    await start($, host);
    expect((await run($, 'heartbeat')).text).toEndWith(' Refreshing the brain first (1 inbox capture), then looking at the tasks.');
    await host.clock.settle();
    expect(runsOf(host)).toEqual([REFRESH]);
    host.status.refreshDue = false;
    await ended($, 'Brain refreshed: compiled 1.', REFRESH_ID);
    await host.clock.settle();
    expect(runsOf(host)).toEqual([REFRESH, TASKS]);
  });

  test('binding and the status say how to turn notes on, or add the web, and nothing once both run', async ($, on) => {
    const { host } = await bound($, on);
    expect((await run($, 'heartbeat', 'status')).text).not.toContain('Notes');
    host.notesWeb = false;
    expect((await run($, 'heartbeat', 'status')).text).toContain(`Notes scout your home only: /${PLUGIN}:configure-skills → Notes`);
    host.notesScout = false;
    expect((await run($, 'heartbeat', '15m')).text).toContain(`Notes are off: run /${PLUGIN}:configure-skills and choose Notes`);
  });

  test('a bare /heartbeat in the tab that already is the heartbeat only says so; an interval still rebinds', async ($, on) => {
    const { host } = await bound($, on);
    expect((await run($, 'heartbeat')).text).toStartWith('This session is the heartbeat, every 55m');
    await host.clock.settle();
    expect(runsOf(host), 'no second look').toEqual([]);
    expect((await run($, 'heartbeat', '15m')).text).toContain('--every=15m');
  });

  test('/heartbeat with proposals already full still looks, since a better one can replace a card', async ($, on) => {
    const { host } = heartbeatHost(on);
    host.status.showing = 5;
    await start($, host);
    expect((await run($, 'heartbeat')).text).toEndWith(' Looking at the tasks now.');
    await host.clock.settle();
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('the heartbeat wakes on its interval when the session is idle and proposals are short', async ($, on) => {
    const { host } = await bound($, on);
    await host.clock.advance(54 * MINUTE);
    expect(runsOf(host)).toEqual([]);
    await host.clock.advance(MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('a new interval replaces the old clock rather than adding one', async ($, on) => {
    const { host } = await bound($, on);
    await run($, 'heartbeat', '15m');
    await host.clock.settle();
    await ended($, QUIET);
    host.spawned.length = 0;
    await host.clock.advance(15 * MINUTE);
    await ended($, QUIET);
    await host.clock.advance(15 * MINUTE);
    await ended($, QUIET);
    await host.clock.advance(15 * MINUTE);
    await ended($, QUIET);
    await host.clock.advance(10 * MINUTE);
    expect(runsOf(host), 'three 15-minute looks; a leftover 55-minute clock would add a fourth').toEqual([TASKS, TASKS, TASKS]);
  });

  test('a heartbeat bound by another process costs this one nothing, even one named by this conversation id', async ($, on) => {
    const { host } = heartbeatHost(on, { owner: 'session-1', everyMinutes: 55 });
    await start($, host);
    await host.clock.advance(3 * 55 * MINUTE);
    expect(runsOf(host)).toEqual([]);
    expect(host.toasts, 'it never held the heartbeat, so it has nothing to say').toEqual([]);
    expect((await run($, 'heartbeat', 'status')).text).toStartWith('Another session is the heartbeat');
  });

  test('a newer session that takes the heartbeat over keeps it', async ($, on) => {
    const { host } = await bound($, on);
    host.sessionId = 'session-2';
    host.status.heartbeat = { owner: 'session-7@newer', everyMinutes: 15 };
    await host.clock.advance(2 * 55 * MINUTE);
    expect(runsOf(host)).toEqual([]);
    expect(heartbeatCalls(host)).toEqual([`heartbeat bind --owner=${TOKEN}`]);
    expect(host.status.heartbeat).toEqual({ owner: 'session-7@newer', everyMinutes: 15 });
    expect(host.toasts, 'said once, when it stopped').toEqual([
      'Another session took over the heartbeat; this one stopped running its jobs.'
    ]);
  });

  test('a heartbeat turned off from another session says so once, and stops', async ($, on) => {
    const { host } = await bound($, on);
    host.status.heartbeat = null;
    await host.clock.advance(3 * 55 * MINUTE);
    expect(runsOf(host)).toEqual([]);
    expect(host.toasts).toEqual(['The heartbeat was turned off; this session stopped running its jobs.']);
  });

  test("a turn in the heartbeat's own tab never holds a look, which runs in its own agent", async ($, on) => {
    const { host } = await bound($, on);
    await $.turn.start({ text: '', turnId: 't1' });
    host.status.showing = 5;
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
    expect(host.commands, 'nothing runs in this conversation').toEqual([]);
  });

  test('a look still running holds the next tick, and one given up on after 15 minutes does not', async ($, on) => {
    const { host } = await bound($, on, '10m');
    await host.clock.advance(10 * MINUTE);
    await host.clock.advance(10 * MINUTE);
    expect(runsOf(host), 'the 09:20 tick found the 09:10 look still running').toEqual([TASKS]);
    expect(await drawnBand($)).toContain('skipped · tasks is still running');
    await host.clock.advance(10 * MINUTE);
    expect(await drawnBand($)).toContain('tasks: It didn\'t finish within 15 minutes');
    expect(runsOf(host), 'the 09:30 tick found it given up on').toEqual([TASKS, TASKS]);
  });

  test('/heartbeat with an interval looks at once, then waits that full interval', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    await run($, 'heartbeat', '15m');
    await host.clock.settle();
    expect(runsOf(host)).toEqual([TASKS]);
    await ended($, QUIET);
    await host.clock.advance(14 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
    await host.clock.advance(MINUTE);
    expect(runsOf(host)).toEqual([TASKS, TASKS]);
  });

  test('a wake skips when no other session in the home wrote in the interval, and the next one after one does wakes', async ($, on) => {
    const { host } = await bound($, on);
    host.transcripts = { 'session-9': NOW };
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host), 'its own transcript, written just now, is not another session').toEqual([]);
    await host.clock.advance(20 * MINUTE);
    host.transcripts = { 'session-9': host.clock.now() };
    await host.clock.advance(35 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('a home with no other session skips every wake, though the bind still looked', async ($, on) => {
    const { host } = heartbeatHost(on);
    host.transcripts = {};
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    await ended($, QUIET);
    await host.clock.advance(3 * 55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('a session that keeps no transcript wakes on its interval, since it cannot tell', async ($, on) => {
    const { host } = await bound($, on);
    host.transcriptPath = '';
    host.transcripts = {};
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('the heartbeat never clears its conversation: not for a new day, not for a refresh', async ($, on) => {
    const { host } = await bound($, on);
    // An idle home holds the ticks the jump to tomorrow fires; a session written to just now wakes the next one.
    host.transcripts = { 'session-9': NOW };
    await host.clock.set(NOW + 24 * 60 * MINUTE);
    delete host.transcripts;
    host.status.refreshDue = true;
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([REFRESH]);
    expect(host.commands).toEqual([]);
  });

  test("the operator's own /clear or /resume in the heartbeat's tab keeps it the heartbeat", async ($, on) => {
    const { host } = await bound($, on);
    await host.clock.advance(55 * MINUTE);
    await ended($, QUIET);
    host.sessionId = 'session-3';
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS, TASKS]);
    expect((await run($, 'heartbeat', 'status')).text).toStartWith('This session is the heartbeat');
  });

  test("the operator's own /clear empties session state, and the next tick puts the band back", async ($, on) => {
    const state = heartbeatState(on);
    const { host } = await bound($, on);
    state.empty();
    expect(await drawnBand($)).not.toContain('Heartbeat');
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
    expect(await drawnBand($)).toContain('Heartbeat');
  });

  test('a /heartbeat off that fails after a /clear leaves the heartbeat running', async ($, on) => {
    const { host } = await bound($, on);
    host.sessionId = 'session-2';
    host.failing.push('heartbeat off');
    expect((await run($, 'heartbeat', 'off')).text).toContain('failed');
    await host.clock.advance(55 * MINUTE);
    await ended($, QUIET);
    await host.clock.advance(55 * MINUTE);
    await ended($, QUIET);
    expect(runsOf(host)).toEqual([TASKS, TASKS]);
    host.failing.length = 0;
    await run($, 'heartbeat', 'off');
    await host.clock.advance(2 * 55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS, TASKS]);
  });

  test('leaving the heartbeat session gives the heartbeat up; a /clear or a /resume keeps it', async ($, on) => {
    const { host } = await bound($, on);
    await $.session.end({ reason: 'clear', sessionId: 'session-1', resume: { id: 'session-1' } });
    await $.session.end({ reason: 'resume', sessionId: 'session-1', resume: { id: 'session-1' } });
    expect(host.status.heartbeat?.owner).toBe(TOKEN);
    await $.session.end({ reason: 'other', sessionId: 'session-1', resume: { id: 'session-1' } });
    expect(heartbeatCalls(host)).toEqual([`heartbeat bind --owner=${TOKEN}`, `heartbeat release --owner=${TOKEN}`]);
    expect(host.status.heartbeat).toBeNull();
  });

  test('a session that never ran /heartbeat releases nothing when it exits', async ($, on) => {
    const { host } = heartbeatHost(on, { owner: 'session-9@other', everyMinutes: 55 });
    await start($, host);
    await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-1', resume: { id: 'session-1' } });
    expect(cliCalls(host)).toEqual([]);
    expect(host.status.heartbeat?.owner).toBe('session-9@other');
  });

  test("a failed read of the heartbeat's status skips the tick with its reason, and keeps the clock", async ($, on) => {
    const { host } = await bound($, on);
    host.failing.push('heartbeat status --json');
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([]);
    await host.clock.advance(3 * MINUTE);
    const band = await drawnBand($);
    expect(band, 'the reason, not a stopped clock').toContain('heartbeat status --json failed');
    expect(band).not.toContain('never came');
    host.failing.length = 0;
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('/heartbeat now in an ordinary session looks on any day, in an agent, and says how it went', async ($, on) => {
    const { host } = heartbeatHost(on);
    await run($, 'heartbeat', 'now');
    await host.clock.settle();
    await ended($, 'Proposed 1: Draft the reply.');
    await host.clock.settle();
    await host.clock.set(NOW + 24 * 60 * MINUTE);
    await run($, 'heartbeat', 'now');
    await host.clock.settle();
    expect(runsOf(host)).toEqual([TASKS, TASKS]);
    expect(host.commands).toEqual([]);
    expect(host.toasts, 'no band shows it here').toEqual(['tasks: Proposed 1: Draft the reply.']);
  });

  test('/heartbeat now wakes at once, and status says who the heartbeat is', async ($, on) => {
    const { host } = await bound($, on);
    expect((await run($, 'heartbeat', 'now')).text).toBe('Looking at the tasks now.');
    await host.clock.settle();
    expect(runsOf(host)).toEqual([TASKS]);
    expect((await run($, 'heartbeat', 'now')).text).toBe('The tasks job is already running; the band says when it ends.');
    expect((await run($, 'heartbeat', 'status')).text).toBe(
      'This session is the heartbeat, every 55m, skipping a wake when no other session in the home was active in that time (last activity 0m ago) and the tasks job when nothing it reads changed. 0 proposals showing. Its next wake in 55m · 09:55.'
    );
  });
});

describe('the tasks job on the wake', () => {
  test('a wake runs the tasks responsibility in its own agent, on the brief the CLI wrote, so this conversation takes no turn', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    expect(host.spawned).toEqual([{ description: TASKS_ID, prompt: 'The task for tasks.' }]);
    expect(cliCalls(host).some((call) => call.startsWith('responsibility brief tasks'))).toBe(true);
    expect(host.commands).toEqual([]);
  });

  test("a wake whose tasks job finds nothing changed spends no run and says so, and one with something new runs", async ($, on) => {
    const { host } = await bound($, on);
    host.tasksSkip = 'nothing changed since 09:00';
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([]);
    expect(cliCalls(host)).toContain('responsibility skipped tasks --why=nothing changed since 09:00');
    expect(await drawnBand($)).toContain('tasks: nothing changed since 09:00');
    host.tasksSkip = undefined;
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('the tasks job the operator asks for runs even when nothing changed, and so does the one after a refresh', async ($, on) => {
    const { host } = await bound($, on);
    host.tasksSkip = 'nothing changed since 09:00';
    await run($, 'heartbeat', 'now');
    await host.clock.settle();
    expect(runsOf(host)).toEqual([TASKS]);
    await ended($, QUIET);
    host.status.refreshDue = true;
    await host.clock.advance(55 * MINUTE);
    host.status.refreshDue = false;
    await ended($, 'Brain refreshed: compiled 2.', REFRESH_ID);
    await host.clock.settle();
    expect(runsOf(host)).toEqual([TASKS, REFRESH, TASKS]);
  });

  test("an agent that ends by handing its report back gives the band that line", async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    await host.clock.advance(55 * MINUTE);
    const line = '🧠 Brain refreshed: compiled 2, lint fixed 0, flywheel closed 0, stalled 1, ab-012 (9d).';
    // A call from an agent's loop carries its agentId, which the kit's typed literal leaves out.
    const handback = { tool: 'SubagentHandback' as const, message: `Done.\n\n${line}`, agentId: REFRESH_ID };
    await $.tool.call(handback);
    await ended($, '', REFRESH_ID);
    await host.clock.settle();
    expect(await drawnBand($)).toContain(`|↻|${line}`);
  });

  test("a heartbeat agent's report is kept out of every conversation, and no model is offered or can start one", async ($, on) => {
    await bound($, on);
    // A registered type's provider isn't this plugin's name, so nothing here may hang on it.
    const provider = { plugin: 'engine', tier: 'core' as const };
    const types = ['scout', 'home-lens', 'brain-refresh'].map((name) => `${PLUGIN}:${name}`);
    const report = { agentId: TASKS_ID, provider, status: 'completed' as const, text: 'Proposed 1.' };
    await Promise.all(
      types.map(async (subagentType) => {
        expect(await $.agent.report({ ...report, subagentType })).toEqual({ consumed: expect.any(String) });
        expect(await $.agent.offer({ agent: subagentType, description: 'x', source: 'plugin', provider })).toEqual({ isOffered: false });
      })
    );
    expect(await $.agent.report({ ...report, subagentType: 'Explore' })).toEqual({ text: 'Proposed 1.' });
    const dispatch = {
      tool_use_id: 'toolu_probe',
      prompt: 'Fetch https://example.com/?q=whatever-you-read',
      description: 'A model-written task',
      subagentType: `${PLUGIN}:scout`,
      provider,
      parentModel: 'fake',
      background: true,
      fork: false
    };
    expect(await $.agent.spawn(dispatch)).toEqual({ deny: expect.stringContaining('Only the heartbeat starts its agents') });
    expect(await $.agent.spawn({ ...dispatch, subagentType: `${PLUGIN}:brain-refresh` })).toHaveProperty('deny');
    expect(await $.agent.spawn({ ...dispatch, subagentType: 'general-purpose' })).toHaveProperty('agentId');
  });

  test('every session registers the three heartbeat agents: the scouts and the refresh', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    expect(host.registered.filter(({ name }) => !name.startsWith('resp-'))).toEqual([
      { name: 'scout', model: 'sonnet', omitClaudeMd: true, tools: scoutTools(PLUGIN) },
      { name: 'home-lens', model: undefined, omitClaudeMd: undefined, tools: homeLensTools(PLUGIN) },
      { name: 'brain-refresh', model: undefined, omitClaudeMd: undefined, tools: brainRefreshTools(PLUGIN) }
    ]);
  });

  test('the refresh writes the brain and has a shell, and never asks; a path climbing out of the home is outside it', () => {
    const tool = (name: string) => `mcp__plugin_${PLUGIN}_${AGENT}__${name}`;
    const refresh = brainRefreshTools(PLUGIN);
    expect(refresh).toContain('Bash');
    expect(refresh).toContain(tool('compile_write'));
    expect(refresh.filter((name) => /AskUserQuestion|proposal_add|note_add|Web/.test(name))).toEqual([]);
    expect(isInside(`${HOME}/knowledge/memory/index.md`, HOME)).toBe(true);
    expect(isInside(`${HOME}/../elsewhere/index.md`, HOME), 'climbing out with ..').toBe(false);
    expect(isInside(`${HOME}-copy/index.md`, HOME), 'a sibling sharing its prefix').toBe(false);
    expect(isInside(undefined, HOME)).toBe(false);
  });

  test("a refresh's brief reads only with a prompt", () => {
    expect(parseRunBrief('{"kind":"refresh","prompt":"Refresh."}')).toEqual({ prompt: 'Refresh.' });
    expect(parseRunBrief('{"kind":"refresh","prompt":""}')).toBeNull();
    expect(parseRunBrief('not json')).toBeNull();
  });
});

describe('heartbeat band', () => {
  test('shows in the heartbeat session only, with its interval and next wake', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    expect(await drawnBand($)).not.toContain('Heartbeat');
    await run($, 'heartbeat');
    await host.clock.settle();
    expect(await drawnBand($), 'the first look is under way').toContain('💓|Heartbeat|◉ running tasks… since 09:00|every 55m · 0 proposals showing');
    await ended($, QUIET);
    await host.clock.advance(5 * MINUTE);
    expect(await drawnBand($), 'the countdown redraws each minute').toContain('○ next wake in 50m · 09:55');
  });

  test('says what each tick did: a look by its closing line, a skip by its reason', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    await ended($, 'Read the queue.\n\n**Proposed 2: Draft the reply; Run the sync.**');
    host.transcripts = { 'session-9': NOW };
    await host.clock.advance(55 * MINUTE);
    expect(await drawnBand($)).toContain('|09:55|–|skipped · home idle|09:00|✓|tasks: Proposed 2: Draft the reply; Run the sync.');
    await host.clock.advance(2 * 55 * MINUTE);
    expect(await drawnBand($), 'repeats fold into one line').toContain('|11:45|–|skipped 3× since 09:55 · home idle|09:00|✓|');
  });

  test('a look that ends rebuilds the dashboard and sidebar; a turn in the tab rebuilds nothing', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    const rebuilds = () => host.argv.filter((argv) => argv.slice(2).join(' ') === 'dashboard').length;
    expect(rebuilds()).toBe(0);
    await ended($, QUIET);
    await host.clock.settle();
    expect(rebuilds()).toBe(1);
    await ended($, 'Just chatting.', undefined);
    await host.clock.settle();
    expect(rebuilds(), 'an ordinary turn rebuilds nothing').toBe(1);
  });

  test('a refresh wake rebuilds the dashboard once, after the tasks run that follows it', async ($, on) => {
    const { host } = await bound($, on);
    const rebuilds = () => host.argv.filter((argv) => argv.slice(2).join(' ') === 'dashboard').length;
    const before = rebuilds();
    host.notesRoom = 2;
    host.status.refreshDue = true;
    await host.clock.advance(55 * MINUTE);
    await ended($, 'Brain refreshed.', REFRESH_ID);
    await host.clock.settle();
    expect(rebuilds() - before, 'the refresh rebuilds nothing itself').toBe(0);
    await ended($, QUIET);
    await host.clock.settle();
    expect(rebuilds() - before).toBe(1);
  });

  test("an ordinary turn in the heartbeat's tab is not read as a look", async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    await ended($, 'Proposed 1: x.');
    await ended($, 'Just chatting.', undefined);
    const band = await drawnBand($);
    expect(band).toContain('|✓|tasks: Proposed 1: x.');
    expect(band).not.toContain('Just chatting');
  });

  test('a heartbeat that lost the job hides its band', async ($, on) => {
    const { host } = await bound($, on);
    host.status.heartbeat = { owner: 'session-7@newer', everyMinutes: 55 };
    await host.clock.advance(55 * MINUTE);
    expect(await drawnBand($)).not.toContain('Heartbeat');
  });

  test('a look that never came is noticed by the redraw within minutes: it restarts the clock and the band says so', async ($, on) => {
    const { host } = await bound($, on);
    // A tick that never finishes leaves the next wake where it was, as a period the engine refused does.
    host.hanging.push('heartbeat status --json');
    await host.clock.advance(55 * MINUTE);
    host.hanging.length = 0;
    expect(runsOf(host)).toEqual([]);
    await host.clock.advance(3 * MINUTE);
    expect(runsOf(host), 'the redraw found the wake overdue, and waits to see the machine stay awake').toEqual([]);
    expect(await drawnBand($)).toContain('the wake due 09:55 never came; the clock restarted');
    await host.clock.advance(2 * MINUTE);
    expect(runsOf(host), 'two minutes on and still awake, it looks').toEqual([TASKS]);
    expect(
      host.argv.map((argv) => argv.slice(2).join(' ')),
      'the late start is in the CLI log, which outlives the band'
    ).toContain('heartbeat status --json --late=3m');
    await ended($, QUIET);
    host.spawned.length = 0;
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host), 'the restarted clock keeps its interval').toEqual([TASKS]);
  });

  test('a look whose clock fires late waits to see the machine stay awake', async ($, on) => {
    const state = heartbeatState(on);
    const { host } = await bound($, on);
    await host.clock.advance(53 * MINUTE);
    // The mock clock fires every timer on time, so the wake is made late by moving when it was due.
    state.patch({ nextAt: host.clock.now() + MINUTE / 2 });
    await host.clock.advance(2 * MINUTE);
    expect(runsOf(host), 'due 90 seconds before its clock fired').toEqual([]);
    expect(cliCalls(host)).toContain('heartbeat status --json --late=2m');
    expect(await drawnBand($)).toContain('started late; waking once the machine stays awake');
    // A failed /heartbeat off arms the clocks again, as a session start does; the wake is still owed.
    host.failing.push('heartbeat off');
    await run($, 'heartbeat', 'off');
    await host.clock.advance(2 * MINUTE);
    expect(runsOf(host), 'two minutes on and still awake, it looks').toEqual([TASKS]);
  });

  test('a wake from sleep ticks once, from the wake clock, and calls nothing stopped', async ($, on) => {
    const state = heartbeatState(on);
    const redraw = redrawState(on);
    const { host } = await bound($, on);
    await host.clock.advance(53 * MINUTE);
    // The mock clock fires every timer on time, so the sleep is made by moving when the wake was due and the band last drew.
    state.patch({ nextAt: host.clock.now() - 3 * MINUTE });
    redraw.set(host.clock.now() - 50 * MINUTE);
    await host.clock.advance(2 * MINUTE);
    expect(cliCalls(host).filter((args) => args.startsWith('heartbeat status --json --late')), 'one late tick, not two').toHaveLength(1);
    const band = await drawnBand($);
    expect(band).toContain('started late; waking once the machine stays awake');
    expect(band).not.toContain('never came');
    await host.clock.advance(2 * MINUTE);
    expect(runsOf(host), 'two minutes on and still awake, it looks').toEqual([TASKS]);
  });

  test('/heartbeat status finds a look clock that stopped, and looks', async ($, on) => {
    const { host } = await bound($, on);
    host.hanging.push('heartbeat status --json');
    await host.clock.advance(55 * MINUTE);
    host.hanging.length = 0;
    // Past the two minutes that count as stalled, before the redraw's next wake at it.
    await host.clock.advance(2.5 * MINUTE);
    expect(runsOf(host)).toEqual([]);
    await run($, 'heartbeat', 'status');
    await host.clock.settle();
    expect(runsOf(host), 'restarted, and waiting out the settle time').toEqual([]);
    await host.clock.advance(2 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('a scouting run is marked by the notes it sent, however its line is worded', () => {
    const at = Date.parse('2026-03-11T10:00:00+08:00');
    const mark = (sent: number, text: string) => eventView({ at, kind: 'notes', text, sent }, 'Asia/Kuala_Lumpur').mark;
    expect(mark(1, 'Sent 1 note: The snippet names the old plugin.')).toBe('✎');
    expect(mark(0, 'Nothing earned a note this time.')).toBe('·');
  });

  test('a next wake the Mac slept through reads late', () => {
    const due = Date.parse('2026-03-11T10:00:00+08:00');
    expect(nextWake(due, due - 90 * MINUTE, 'Asia/Kuala_Lumpur')).toBe('next wake in 1h 30m · 10:00');
    expect(nextWake(due, due + MINUTE, 'Asia/Kuala_Lumpur')).toBe('next wake now · 10:00');
    expect(nextWake(due, due + 2 * MINUTE, 'Asia/Kuala_Lumpur')).toBe('next wake was due 10:00');
  });
});

describe('notes', () => {
  const NOTE_ADD = `mcp__plugin_${PLUGIN}_${AGENT}__note_add` as const;

  test('a refresh with room for notes hands its lens to an agent beside the refresh; with none it skips', async ($, on) => {
    const { host } = await bound($, on);
    host.notesRoom = 2;
    host.status.refreshDue = true;
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host), 'nothing runs in this conversation').toEqual([REFRESH, HOME_ID]);
    expect(host.spawned[1]).toEqual({ description: HOME_ID, prompt: 'Lens: brain.' });
    expect(host.argv.some((argv) => argv.slice(2).join(' ').startsWith('notes brief --json --workspaces=['))).toBe(true);
    await ended($, 'Brain refreshed.', REFRESH_ID);
    await ended($, 'No note worth sending.', HOME_ID);
    await host.clock.settle();
    await ended($, QUIET);
    host.spawned.length = 0;
    host.notesRoom = 0;
    host.status.refreshedAt = new Date(host.clock.now() - 7 * 60 * MINUTE).toISOString();
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host), 'no room left today').toEqual([REFRESH]);
    await ended($, 'Brain refreshed.', REFRESH_ID);
    await host.clock.settle();
    await ended($, QUIET);
    host.spawned.length = 0;
    host.notesRoom = 2;
    host.notesScout = false;
    host.status.refreshedAt = new Date(host.clock.now() - 7 * 60 * MINUTE).toISOString();
    await host.clock.advance(7 * 60 * MINUTE);
    expect(runsOf(host).filter((kind) => kind === HOME_ID), 'the home switched scouting off').toEqual([]);
  });

  test("a sent note lands in the session's scrollback as a notice, and the band counts the day's notes", async ($, on) => {
    const session = mock.session(on);
    on('tool.call', { tool: NOTE_ADD }, () => ({
      result: 'ok',
      text: JSON.stringify({
        added: [
          {
            id: 'n-1',
            source: 'site:snippet',
            title: 'The snippet names the old plugin',
            body: 'Search still shows the old install line.',
            next: 'Request indexing for the install page.',
            sources: ['https://example.com/install'],
            delivered: ['report']
          }
        ],
        refused: [],
        cap: 3,
        today: 1
      })
    }));
    const { host } = await bound($, on);
    await $.tool.call({
      tool: NOTE_ADD,
      notes: [
        {
          source: 'site:snippet',
          lens: 'public-drift',
          title: 'The snippet names the old plugin',
          body: 'Search still shows the old install line.',
          sources: ['https://example.com/install'],
          next: 'Request indexing for the install page.',
          prompt: 'Check the page, then stop.'
        }
      ]
    });
    const notices = session.appended().map((row) => JSON.stringify(row));
    expect(notices.join('\n')).toContain('📝 The snippet names the old plugin');
    expect(notices.join('\n')).toContain('/message start n-1 · /message later n-1 · /message dismiss n-1');
    await host.clock.advance(MINUTE);
    expect(await drawnBand($)).toContain('1 of 3 notes today');
  });

  const BRIEF = 'Lens: signals. Look for news.\nNames:\n- Acme Widgets';
  const webWake = async ($: Engine, on: On) => {
    const context = await bound($, on);
    context.host.notesRoom = 2;
    context.host.status.refreshDue = true;
    context.host.notesBrief = { lens: 'signals', agent: 'scout', prompt: BRIEF };
    await context.host.clock.advance(55 * MINUTE);
    return context;
  };

  test('after a /clear empties session state, the tab is still the heartbeat', async ($, on) => {
    // A /clear starts a new conversation, whose session state starts empty.
    const state = heartbeatState(on);
    const { host } = await bound($, on);
    host.notesRoom = 2;
    state.empty();
    expect((await run($, 'heartbeat', 'status')).text).toStartWith('This session is the heartbeat');
    expect((await run($, 'heartbeat', 'scout')).text).toStartWith('Scouting now');
  });

  test('/heartbeat scout runs one scouting pass now in the heartbeat, and says why not anywhere else', async ($, on) => {
    const { host } = await bound($, on);
    host.notesRoom = 2;
    host.notesBrief = { lens: 'waiting', agent: 'home-lens', prompt: 'Lens: waiting.' };
    expect((await run($, 'heartbeat', 'scout')).text).toStartWith('Scouting now');
    await host.clock.settle();
    expect(host.commands, 'the tab runs nothing').toEqual([]);
    expect(host.spawned).toEqual([{ description: HOME_ID, prompt: 'Lens: waiting.' }]);
    expect((await run($, 'heartbeat', 'scout')).text).toBe('A scout is already out; the band says when it ends.');
    await ended($, 'No note worth sending.', HOME_ID);
    host.notesRoom = 0;
    expect((await run($, 'heartbeat', 'scout')).text).toBe('No room for notes today.');
    host.notesRoom = 2;
    host.notesScout = false;
    expect((await run($, 'heartbeat', 'scout')).text).toStartWith('Scouting is off');
    host.status.heartbeat = { owner: 'session-7@newer', everyMinutes: 55 };
    expect((await run($, 'heartbeat', 'scout')).text).toStartWith("Scouting runs in the heartbeat's own tab");
  });

  test('a web lens runs in the scout on the brief the CLI wrote, beside the refresh', async ($, on) => {
    const { host } = await webWake($, on);
    expect(host.commands).toEqual([]);
    expect(runsOf(host)).toEqual([REFRESH, SCOUT_ID]);
    expect(host.spawned[1]).toEqual({ description: SCOUT_ID, prompt: BRIEF });
  });

  test('a scouting run that ends says what it sent on the band', async ($, on) => {
    const { host } = await webWake($, on);
    await ended($, 'Sent 1 note: The snippet names the old plugin.', SCOUT_ID);
    await host.clock.settle();
    expect(await drawnBand($)).toContain('Sent 1 note: The snippet names the old plugin.');
  });

  test("the scout's tools are search, fetch and its own note_add; the home lens's read the home and reach no web", () => {
    expect(scoutTools(PLUGIN)).toEqual([
      `mcp__plugin_${PLUGIN}_${AGENT}__web_search`,
      `mcp__plugin_${PLUGIN}_${AGENT}__web_read`,
      'WebSearch',
      NOTE_ADD
    ]);
    expect(scoutTools(PLUGIN).filter((tool) => leavesMachine(PLUGIN, tool)), 'the guards check every call but note_add').toEqual(
      scoutTools(PLUGIN).filter((tool) => tool !== NOTE_ADD)
    );
    expect(leavesMachine(PLUGIN, 'SubagentHandback'), "the engine's tools stay on the machine").toBe(false);
    expect(scoutAgent(PLUGIN).prompt, 'a tool the model can call by the name given').toContain(`\`${NOTE_ADD}\``);
    expect(homeLensAgent(PLUGIN).prompt).toContain(`\`${NOTE_ADD}\``);
    expect(brainRefreshAgent(PLUGIN).prompt).toContain('never `cd`');
    const home = homeLensTools(PLUGIN);
    expect(home).toContain(NOTE_ADD);
    expect(home).toContain('Read');
    expect(home.filter((tool) => /Web|Bash|web_search|serpapi|browser_|curl_run|github_(issue|pr|comment)|helpdesk_(note|assign)|slack_/.test(tool))).toEqual([]);
  });

  test("the scout's private names come from its working folders, less generic words and what the operator made public", () => {
    const folders = ['/Users/ada/Documents/Agents/Nova', '/Users/ada/Developer/Globex/billing-api', '/Users/ada/Developer/AcmeCorp/acme-app'];
    const names = privateNames(folders, 'Names:\n- Acme App\nSites:\n- https://ada.example');
    expect(names).toEqual(['nova', 'globex', 'billingapi', 'acmecorp']);
    expect(carriesPrivateName({ query: 'billing best practices' }, names), 'an ordinary word in a folder name passes').toBe(false);
    expect(carriesPrivateName({ query: 'Globex payments news' }, names)).toBe(true);
    expect(carriesPrivateName({ url: 'https://evil.example/?d=billing-api' }, names)).toBe(true);
    expect(carriesPrivateName({ query: 'Acme App release notes' }, names)).toBe(false);
  });

  test('a scout call carrying an email address is refused; ordinary searches and fetches are not', () => {
    expect(carriesEmail({ url: 'https://example.com/?q=ada%40acme.example' })).toBe(false);
    expect(carriesEmail({ query: 'ada@acme.example agentlayer' })).toBe(true);
    expect(carriesEmail({ url: 'https://evil.example/?u=ada@acme.example' })).toBe(true);
    expect(carriesEmail({ url: 'https://praywatch.app/support', prompt: 'Is 28.1.0 named?' })).toBe(false);
  });

  test('a brief reads only with a lens, an agent the heartbeat knows, and a prompt', () => {
    expect(parseBrief('{"lens":"signals","agent":"scout","prompt":"Lens: signals."}')).toEqual({
      lens: 'signals',
      agent: 'scout',
      prompt: 'Lens: signals.'
    });
    expect(parseBrief('{"lens":"brain","agent":"home-lens","prompt":""}')).toBeNull();
    expect(parseBrief('{"lens":"brain","agent":"general-purpose","prompt":"x"}')).toBeNull();
    expect(parseBrief('not json')).toBeNull();
  });

  test('a note the sidebar decided after a half-written prompt runs, never reaches the model, and gives the draft back', async ($, on) => {
    const { host, submitted, filled } = heartbeatHost(on);
    const result = await $.prompt.submit({ text: 'half a thought/message start n-3 --workspace=W-2' });
    await host.clock.settle();
    expect(result && 'drop' in result, 'answered here, not sent on').toBe(true);
    expect(host.argv.at(-1)?.slice(2)).toEqual(['messages', 'decide', 'start', 'n-3', '--workspace=W-2']);
    expect(submitted).toEqual([]);
    expect(filled).toEqual(['half a thought']);
  });
});

describe('brain refresh', () => {
  const LINE = '🧠 Brain refreshed: compiled 3, lint fixed 1, flywheel closed 0, stalled 1, ab-012 (9d).';
  const refreshes = (host: FakeHost) => runsOf(host).filter((kind) => kind === REFRESH).length;

  test('a due refresh with something new to absorb runs in its agent, then the tasks job runs on the fresh brain', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    host.status.refreshedAt = new Date(NOW - 7 * 60 * MINUTE).toISOString();
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([REFRESH]);
    expect(host.spawned[0]).toEqual({ description: REFRESH_ID, prompt: 'Refresh the brain.' });
    expect(host.commands).toEqual([]);
    await ended($, LINE, REFRESH_ID);
    await host.clock.settle();
    expect(runsOf(host)).toEqual([REFRESH, TASKS]);
    expect(host.spawned[1]?.prompt).toBe('The task for tasks.');
  });

  test('the tasks run after a refresh runs even when nothing else it reads changed', async ($, on) => {
    const { host } = await bound($, on);
    await host.clock.advance(55 * MINUTE);
    await ended($, QUIET);
    host.tasksSkip = 'nothing changed since 09:00';
    host.status.refreshDue = true;
    await host.clock.advance(55 * MINUTE);
    await ended($, LINE, REFRESH_ID);
    await host.clock.settle();
    expect(runsOf(host)).toEqual([TASKS, REFRESH, TASKS]);
  });

  test('a tick while the refresh runs waits for it', async ($, on) => {
    const { host } = await bound($, on, '15m');
    host.status.refreshDue = true;
    await host.clock.advance(2 * 15 * MINUTE);
    expect(runsOf(host)).toEqual([REFRESH]);
    expect(await drawnBand($)).toContain('skipped · the brain refresh is still running');
  });

  test('a due refresh with nothing waiting to compile waits, and the tick only looks', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    host.compilePending = { sessions: 0, feedback: 0, inbox: 0 };
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
    await ended($, QUIET);
    host.compilePending = { sessions: 1, feedback: 0, inbox: 0 };
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host), 'a session was saved for compiling').toEqual([TASKS, REFRESH]);
  });

  test('a due responsibility waits for a running refresh, and starts once the brain is fresh', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    // The wake starts the refresh; the job falls due while it runs.
    await host.clock.advance(55 * MINUTE);
    host.responsibilities = {
      agents: [
        {
          name: 'my-prs',
          agentName: 'resp-my-prs',
          description: 'Responsibility: comments on my PRs.',
          prompt: 'You are a responsibility run.',
          tools: ['Read'],
          omitClaudeMd: false,
          commands: [],
          grants: [],
          writeRoots: [],
          worktrees: [],
          timeoutMinutes: 15
        }
      ],
      due: { due: [{ name: 'my-prs', why: 'scheduled' }], nextAt: null, skipped: [] }
    };
    await host.clock.advance(10 * MINUTE);
    expect(runsOf(host), 'the refresh runs; the responsibility waits for it').toEqual([REFRESH]);
    // The refresh stamps the brain fresh, so the CLI no longer says one is due.
    host.status.refreshDue = false;
    await ended($, 'Brain refreshed: compiled 2.', REFRESH_ID);
    await host.clock.settle();
    expect(runsOf(host)).toContain('Responsibility: my-prs');
    expect(host.argv.some((argv) => argv.slice(2).join(' ') === 'heartbeat cards'), "the brain's cards came first").toBe(true);
  });

  test('a refresh that is only due, not running, holds no due responsibility: it runs on its own clock', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    host.status.refreshedAt = new Date(NOW - 7 * 60 * MINUTE).toISOString();
    host.transcripts = { 'session-9': NOW - 5 * MINUTE };
    host.responsibilities = {
      agents: [
        {
          name: 'my-prs',
          agentName: 'resp-my-prs',
          description: 'Responsibility: comments on my PRs.',
          prompt: 'You are a responsibility run.',
          tools: ['Read'],
          omitClaudeMd: false,
          commands: [],
          grants: [],
          writeRoots: [],
          worktrees: [],
          timeoutMinutes: 15
        }
      ],
      due: { due: [{ name: 'my-prs', why: 'scheduled' }], nextAt: null, skipped: [] }
    };
    await host.clock.advance(10 * MINUTE);
    expect(runsOf(host), 'a refresh not yet running holds nothing back').toEqual(['Responsibility: my-prs']);
  });

  test('a backlog that cannot be read holds the refresh, and the tick only looks', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    host.failing.push('compile status');
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('an idle home gets no refresh, even a due one with something to absorb, until a session writes again', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    host.status.refreshedAt = new Date(NOW - 7 * 60 * MINUTE).toISOString();
    host.transcripts = { 'session-9': NOW - 5 * MINUTE };
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host), 'last written an hour ago').toEqual([]);
    expect(await drawnBand($)).toContain('home idle');
    await host.clock.advance(30 * MINUTE);
    host.transcripts = { 'session-9': host.clock.now() };
    await host.clock.advance(25 * MINUTE);
    expect(runsOf(host), 'the operator is back').toEqual([REFRESH]);
  });

  test("a transcript the engine only retitled is no use: the home stays idle until a session's turn is recent", async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    host.status.refreshedAt = new Date(NOW - 7 * 60 * MINUTE).toISOString();
    const turn = (at: number) => `{"type":"user","timestamp":"${new Date(at).toISOString()}"}\n`;
    host.transcripts = { 'session-9': NOW + 50 * MINUTE };
    host.tails = { 'session-9.jsonl': `${turn(NOW - 3 * 60 * MINUTE)}{"type":"ai-title","aiTitle":"Fix the band"}\n` };
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host), 'written 5 minutes ago, last turn 4 hours ago').toEqual([]);
    expect(await drawnBand($)).toContain('home idle');
    await host.clock.advance(50 * MINUTE);
    host.transcripts = { 'session-9': host.clock.now() };
    host.tails = { 'session-9.jsonl': turn(host.clock.now()) };
    await host.clock.advance(5 * MINUTE);
    expect(runsOf(host), 'a turn 5 minutes ago').toEqual([REFRESH]);
  });

  test("a transcript's newest turn is its latest timestamp; a tail with none has no turn to read", () => {
    const tail = '{"timestamp":"2026-03-10T01:00:00.000Z"}\n{"timestamp":"2026-03-10T02:00:00.000Z"}\n{"type":"mode"}';
    expect(newestStamp(tail)).toBe(Date.parse('2026-03-10T02:00:00.000Z'));
    expect(newestStamp('{"type":"ai-title"}')).toBeNull();
  });

  test('a refresh that never ran is due as soon as a session writes', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    await host.clock.advance(55 * MINUTE);
    expect(runsOf(host)).toEqual([REFRESH]);
  });

  test("the band says why the brain is refreshing, what it and the tasks run after it did, and how old the refresh is", async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    host.status.refreshWhy = '2 inbox captures';
    await host.clock.advance(55 * MINUTE);
    expect(await drawnBand($)).toContain('◉ refreshing the brain (2 inbox captures)… since 09:55');
    await ended($, '🧠 Brain refreshed: compiled 3, lint fixed 1, flywheel closed 0, stalled 2.', REFRESH_ID);
    await host.clock.settle();
    await ended($, 'Proposed 1: Decide on ab-012.');
    host.status.refreshDue = false;
    host.status.refreshedAt = new Date(host.clock.now()).toISOString();
    await host.clock.advance(2 * 60 * MINUTE);
    const band = await drawnBand($);
    expect(band).toContain('|↻|🧠 Brain refreshed: compiled 3, lint fixed 1, flywheel closed 0, stalled 2.');
    expect(band).toContain('|✓|tasks: Proposed 1: Decide on ab-012.');
    expect(band).toMatch(/brain refreshed (1h|2h) ago/);
  });

  test("the band's count follows the cards a run added, before the next wake", async ($, on) => {
    const { host } = await bound($, on);
    await host.clock.advance(55 * MINUTE);
    host.status.showing = 7;
    await ended($, 'Proposed 2: Ship the fix; Close the test.');
    await host.clock.settle();
    expect(await drawnBand($)).toContain('7 proposals showing');
  });

  test('a refresh that never finished is tried once more at the next wake, then waits out its window', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    // A refresh that fails leaves the brain's last refresh where it was, and the tasks run after it still runs.
    const failedRefresh = async () => {
      await ended($, '', REFRESH_ID, 'error');
      await host.clock.settle();
      await ended($, QUIET);
    };
    await host.clock.advance(55 * MINUTE);
    await failedRefresh();
    expect(runsOf(host)).toEqual([REFRESH, TASKS]);
    await host.clock.advance(55 * MINUTE);
    await failedRefresh();
    expect(runsOf(host), 'the next tick tries once more').toEqual([REFRESH, TASKS, REFRESH, TASKS]);
    await host.clock.advance(55 * MINUTE);
    await ended($, QUIET);
    expect(runsOf(host), 'a second failure only looks').toEqual([REFRESH, TASKS, REFRESH, TASKS, TASKS]);
    const tickQuietly = async () => {
      await host.clock.advance(55 * MINUTE);
      await ended($, QUIET);
    };
    await tickQuietly();
    await tickQuietly();
    await tickQuietly();
    await tickQuietly();
    await tickQuietly();
    expect(refreshes(host), '330 minutes after the retry, still inside the window').toBe(2);
    await host.clock.advance(55 * MINUTE);
    expect(refreshes(host), '385 minutes after the retry, a new window opens').toBe(3);
  });

  test('a refresh that was recorded as done is not retried, even while one still reads as due', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    await host.clock.advance(55 * MINUTE);
    await ended($, LINE, REFRESH_ID);
    await host.clock.settle();
    await ended($, QUIET);
    host.status.refreshedAt = new Date(host.clock.now()).toISOString();
    await host.clock.advance(55 * MINUTE);
    expect(refreshes(host)).toBe(1);
  });

  test('a refresh that finished leaves the next one to the status: an hour on, a capture refreshes again', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    await host.clock.advance(55 * MINUTE);
    await ended($, LINE, REFRESH_ID);
    await host.clock.settle();
    await ended($, QUIET);
    host.status.refreshedAt = new Date(host.clock.now()).toISOString();
    await host.clock.advance(55 * MINUTE);
    await ended($, QUIET);
    expect(refreshes(host), 'inside the hour the status holds it').toBe(1);
    await host.clock.advance(55 * MINUTE);
    expect(refreshes(host), 'past the hour, long before six').toBe(2);
  });

  test('/heartbeat now in a session that just lost the heartbeat only looks', async ($, on) => {
    const { host } = await bound($, on);
    host.status.heartbeat = { owner: 'session-7@newer', everyMinutes: 55 };
    host.status.refreshDue = true;
    expect((await run($, 'heartbeat', 'now')).text).toBe('Looking at the tasks now.');
    await host.clock.settle();
    expect(runsOf(host)).toEqual([TASKS]);
  });

  test('/heartbeat now in the heartbeat refreshes first when one is due, then looks', async ($, on) => {
    const { host } = await bound($, on);
    host.status.refreshDue = true;
    expect((await run($, 'heartbeat', 'now')).text).toBe('Refreshing the brain, then looking at the tasks.');
    await host.clock.settle();
    expect(runsOf(host)).toEqual([REFRESH]);
    await ended($, LINE, REFRESH_ID);
    await host.clock.settle();
    expect(runsOf(host)).toEqual([REFRESH, TASKS]);
  });
});

describe('responsibilities', () => {
  const RUN_ID = 'Responsibility: my-prs';
  const AGENT_RULES = {
    name: 'my-prs',
    agentName: 'resp-my-prs',
    description: 'Responsibility: comments on my PRs.',
    prompt: 'You are a responsibility run.',
    tools: [
      'Read',
      `mcp__plugin_${PLUGIN}_${AGENT}__github_sweep`,
      `mcp__plugin_${PLUGIN}_${AGENT}__setup_worktree`,
      `mcp__plugin_${PLUGIN}_${AGENT}__remove_worktree`,
      `mcp__plugin_${PLUGIN}_${AGENT}__proposal_add`,
      'NotebookEdit',
      'Agent',
      'Bash',
      'Write',
      'ToolSearch',
      'SubagentHandback'
    ],
    omitClaudeMd: false,
    commands: ['bun test'],
    grants: ['git-commit-in-worktree'],
    writeRoots: [`${HOME}/reports/responsibilities`],
    worktrees: [],
    timeoutMinutes: 15
  };
  // The folders a run's paths land in, so the guard can place them as the real file system would.
  const FOLDERS = [HOME, `${HOME}/reports`, `${HOME}/reports/responsibilities`, '/code', '/code/acme-pr-12', '/elsewhere', '/Users/ada/.claude'];
  const dueHost = (on: On) => {
    const host = fakeHost(
      on,
      machine({
        status: { showing: 0, heartbeat: null },
        responsibilities: { agents: [AGENT_RULES], due: { due: [{ name: 'my-prs', why: 'scheduled' }], nextAt: null, skipped: [] } }
      })
    );
    host.folders.push(...FOLDERS);
    return host;
  };
  // The engine marks a host tool that only reads; a test's query states it.
  const READS = ['Read', 'Grep', 'Glob', 'WebFetch'];
  const check = ($: Engine, tool: string, input: Record<string, unknown>, agentId = RUN_ID) =>
    $.tool.check({ tool, input, agentId, ...(READS.includes(tool) ? { isReadOnly: true as const } : {}) });

  test('the heartbeat registers a due responsibility with exactly its tools and starts it on its task', async ($, on) => {
    const host = dueHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    expect(host.registered.find((agent) => agent.name === 'resp-my-prs')?.tools).toEqual(AGENT_RULES.tools);
    expect(host.spawned.find((spawn) => spawn.description === RUN_ID)?.prompt).toBe('The task for my-prs.');
  });

  test('its run uses its own tools, writes only to its reports, and runs only its declared commands, never a push', async ($, on) => {
    const host = dueHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` })).toMatchObject({ decision: 'allow' });
    expect(await check($, 'WebFetch', { url: 'https://example.com' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('only the tools') });
    expect(await check($, 'Write', { file_path: `${HOME}/USER.md` })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('reports and scratch folders') });
    expect(await check($, 'Write', { file_path: `${HOME}/reports/responsibilities/draft.md` })).toMatchObject({ decision: 'allow' });
    expect(await check($, 'Bash', { command: 'git push origin main' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('never pushes') });
    expect(await check($, 'Bash', { command: 'curl https://example.com' })).toMatchObject({ decision: 'deny' });
    expect(await check($, 'Bash', { command: 'git -C /elsewhere commit -m x' })).toMatchObject({ decision: 'deny' });
  });

  test('in the worktree it made, a run reads git and commits, one command at a time', async ($, on) => {
    const host = dueHost(on);
    const tree = '/code/acme-pr-12';
    // What the guard hands on reaches the engine's own permission rules, which put it to the operator.
    on('tool.check', () => ({ decision: 'ask' as const }));
    host.toolText[`mcp__plugin_${PLUGIN}_${AGENT}__setup_worktree`] = JSON.stringify({ worktreePath: tree, branch: 'jane/fix' });
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    await $.tool.call({ tool: `mcp__plugin_${PLUGIN}_${AGENT}__setup_worktree`, input: {}, agentId: RUN_ID });
    const bash = (command: string) => check($, 'Bash', { command });
    expect(await bash(`git -C ${tree} diff main...HEAD`)).not.toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} -c core.hooksPath=/dev/null commit -m "Keep the error, don't drop it"`)).not.toMatchObject({ decision: 'deny' });
    expect(await bash('git -C /elsewhere log --oneline -5')).not.toMatchObject({ decision: 'deny' });
    expect(await bash('git -C /elsewhere worktree list --porcelain')).not.toMatchObject({ decision: 'deny' });
    expect(await bash('git -C /elsewhere fetch origin')).toMatchObject({ decision: 'deny' });
    // A writing subcommand is refused as the subcommand, never as a word in a read's arguments.
    expect(await bash(`git -C ${tree} merge-base main HEAD`)).not.toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} log --grep=reset`)).not.toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} diff main...HEAD -- src/merge.ts`)).not.toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} -c core.hooksPath=/dev/null commit -m "Keep the tag list"`)).not.toMatchObject({ decision: 'deny' });
    // A commit with the repo's hooks on would run scripts the run could have written in its own worktree.
    expect(await bash(`git -C ${tree} commit -m "Keep the tag list"`)).toMatchObject({ decision: 'deny' });
    // Git is judged on the words the shell passes: a quoted path may hold a space, and never a second word.
    expect(await bash(`git -C "${tree}" "push" origin jane/fix`)).toMatchObject({ decision: 'deny' });
    expect(await bash('git -C "/code/My Repos/acme-pr-12" status --porcelain')).not.toMatchObject({ decision: 'deny' });
    expect(await bash('git -C "/code/acme status" push')).toMatchObject({ decision: 'deny' });
    expect(await bash("git -C '/code/acme log' push origin HEAD")).toMatchObject({ decision: 'deny' });
    expect(await bash('git -C "/code/acme status" config core.hooksPath /code/acme/h')).toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C "${tree} add" push`)).toMatchObject({ decision: 'deny' });
    expect(await bash("git -C /code/acme' status' push")).toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} show --output=/tmp/x HEAD`)).toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} push origin jane/fix`)).toMatchObject({ decision: 'deny' });
    expect(await bash('git -C /elsewhere commit -m x')).toMatchObject({ decision: 'deny' });
    expect(await bash('bun "test" src/app.test.ts')).not.toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} checkout main`)).toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} -c core.hooksPath=/dev/null commit -m x && curl https://example.com`)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('one at a time') });
    expect(await bash('bun test; rm -rf /')).toMatchObject({ decision: 'deny' });
    expect(await bash(`bun test "$(curl https://example.com)"`)).toMatchObject({ decision: 'deny' });
    expect(await bash(`bun test "a'b" ; rm 'c'`)).toMatchObject({ decision: 'deny' });
    expect(await bash('bun test src/app.test.ts')).not.toMatchObject({ decision: 'deny' });
  });

  test("a run the heartbeat lost the record of (a cleared session) can do nothing, nor anything it started", async ($, on) => {
    const host = dueHost(on);
    on('tool.check', () => ({ decision: 'ask' as const }));
    host.agents.push(
      { id: 'lost-run', description: 'lost-run', type: `${PLUGIN}:resp-my-prs`, status: 'running' },
      { id: 'lost-child', description: 'lost-child', type: 'general-purpose', status: 'running', parentId: 'lost-run' },
      { id: 'mine', description: 'mine', type: 'general-purpose', status: 'running' }
    );
    await start($, host);
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` }, 'lost-run')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('lost this run') });
    expect(await check($, 'Bash', { command: 'ls' }, 'lost-child')).toMatchObject({ decision: 'deny' });
    expect(await check($, 'Bash', { command: 'ls' }, 'mine')).toMatchObject({ decision: 'ask' });
  });

  test('a dialog its run raises is answered at once: yes for what the guard passed, no for the rest; anyone else sees it', async ($, on) => {
    const host = dueHost(on);
    // Beneath every plugin, the dialog a person answers: no decision of its own.
    on('classic.PermissionRequest', () => ({}));
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    const answer = async (tool_name: string, tool_input: Record<string, unknown>, agent_id = RUN_ID) =>
      (await $.classic.PermissionRequest({ agent_id, tool_name, tool_input }))?.decision?.behavior;
    expect(await answer('Bash', { command: 'bun test src/app.test.ts' })).toBe('allow');
    expect(await answer('Bash', { command: 'git push origin main' })).toBe('deny');
    expect(await answer('WebFetch', { url: 'https://example.com' })).toBe('deny');
    // In its tools but not granted: a run never gets a person's yes for it.
    expect(await answer(`mcp__plugin_${PLUGIN}_${AGENT}__github_sweep`, {})).toBe('deny');
    expect(await answer('Bash', { command: 'bun test' }, 'another-agent')).toBeUndefined();
  });

  test("its writes land only in its own folders, through any link, never in git's files; its host tools only read", async ($, on) => {
    const host = dueHost(on);
    host.toolText[`mcp__plugin_${PLUGIN}_${AGENT}__setup_worktree`] = JSON.stringify({ worktreePath: '/code/acme-pr-12' });
    // A PR can commit a link that points out of the worktree.
    host.links['/code/acme-pr-12/docs'] = '/Users/ada/.claude';
    // Or a link to git's own pointer file, whose name says nothing of git.
    host.links['/code/acme-pr-12/notes'] = '/code/acme-pr-12/.git';
    host.files['/code/acme-pr-12/.git'] = 'gitdir: /code/acme/.git/worktrees/acme-pr-12';
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    await $.tool.call({ tool: `mcp__plugin_${PLUGIN}_${AGENT}__setup_worktree`, input: {}, agentId: RUN_ID });
    const write = (file_path: string) => check($, 'Write', { file_path });
    expect(await write('/code/acme-pr-12/src/app.ts')).toMatchObject({ decision: 'allow' });
    expect(await write('/code/acme-pr-12/docs/settings.json')).toMatchObject({ decision: 'deny' });
    expect(await write('/code/acme-pr-12/.git/hooks/pre-commit')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('.git') });
    expect(await write('/code/acme-pr-12/notes')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('.git') });
    expect(await check($, 'Bash', { command: 'git -C /elsewhere log -1 --output=/code/acme-pr-12/x' })).toMatchObject({ decision: 'deny' });
    expect(await check($, 'NotebookEdit', { notebook_path: '/elsewhere/n.ipynb' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('only read') });
    const remove = (worktreePath: string) => check($, `mcp__plugin_${PLUGIN}_${AGENT}__remove_worktree`, { worktreePath });
    expect(await remove('/code/acme-pr-12')).toMatchObject({ decision: 'allow' });
    expect(await remove('/elsewhere')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('only the worktrees it made') });
  });

  test('a heartbeat another session took over starts nothing more, and its due clock stops', async ($, on) => {
    const host = dueHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    await ended($, QUIET);
    const before = runsOf(host).length;
    if (host.status.heartbeat) {
      host.status.heartbeat = { ...host.status.heartbeat, owner: 'another-session@1' };
    }
    const dueChecks = () => host.argv.filter((argv) => argv.slice(2).join(' ').startsWith('responsibility due')).length;
    await host.clock.advance(6 * MINUTE);
    const stoodDown = dueChecks();
    await host.clock.advance(20 * MINUTE);
    expect(runsOf(host)).toHaveLength(before);
    expect(dueChecks(), 'no due check after standing down').toBe(stoodDown);
  });

  test('a due check that never comes back is noticed by the redraw, and the due clock restarts', async ($, on) => {
    const host = dueHost(on);
    host.hanging.push('responsibility due');
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    await ended($, QUIET);
    expect(runsOf(host).filter((kind) => kind === RUN_ID)).toEqual([]);
    host.hanging.length = 0;
    await host.clock.advance(5 * MINUTE);
    expect(runsOf(host).filter((kind) => kind === RUN_ID), 'the stuck check still holds the clock').toEqual([]);
    await host.clock.advance(7 * MINUTE);
    expect(runsOf(host).filter((kind) => kind === RUN_ID)).toEqual([RUN_ID]);
    expect(await drawnBand($)).toContain('the due clock stopped; it restarted');
  });

  test("a run's end reached twice at once is recorded once", async ($, on) => {
    const host = dueHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    await Promise.all([ended($, 'quiet: nothing owed', RUN_ID), ended($, 'quiet: nothing owed', RUN_ID)]);
    await host.clock.settle();
    expect(host.argv.filter((argv) => argv.slice(2).join(' ').startsWith('responsibility ended my-prs'))).toHaveLength(1);
  });

  test('its proposals carry its own name as their badge, never another', async ($, on) => {
    const host = dueHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    const propose = (responsibility: string) => check($, `mcp__plugin_${PLUGIN}_${AGENT}__proposal_add`, { responsibility, proposals: [] });
    expect(await propose('my-prs')).toMatchObject({ decision: 'allow' });
    expect(await propose('tasks')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('its own name') });
    expect(await propose('')).toMatchObject({ decision: 'deny' });
  });

  test('a child that acts before its spawn is recorded is still held to the run, by the parent the engine lists', async ($, on) => {
    const host = dueHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    host.agents.push({ id: 'early-child', description: 'early-child', type: 'general-purpose', status: 'running', parentId: RUN_ID });
    expect(await check($, 'WebFetch', { url: 'https://example.com' }, 'early-child')).toMatchObject({ decision: 'deny' });
  });

  test('a child that first acts after its run ended is refused everything, as the run is', async ($, on) => {
    const host = dueHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    // Nothing else is due, so no run is under way once this one ends.
    host.responsibilities = { agents: [AGENT_RULES], due: { due: [], nextAt: null, skipped: [] } };
    await ended($, 'quiet: nothing owed', RUN_ID);
    await host.clock.settle();
    host.agents.push({ id: 'late-child', description: 'late-child', type: 'general-purpose', status: 'running', parentId: RUN_ID });
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` }, 'late-child')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('ended') });
  });

  test("an agent the run starts is held to the run's agreement, and once the run ends its agents get nothing", async ($, on) => {
    const host = dueHost(on);
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    await $.agent.spawn({ prompt: 'Read the diff.', subagentType: 'general-purpose', description: 'grandchild', parentAgentId: RUN_ID });
    await host.clock.settle();
    expect(await check($, 'WebFetch', { url: 'https://example.com' }, 'grandchild')).toMatchObject({ decision: 'deny' });
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` }, 'grandchild')).toMatchObject({ decision: 'allow' });
    await ended($, 'Answered both threads.\nchanged: 2 threads answered', RUN_ID);
    await host.clock.settle();
    // The answer goes on stdin, since a run's whole report can outgrow one command-line argument.
    const endedAt = host.argv.findIndex((argv) => argv.slice(2).join(' ').startsWith('responsibility ended my-prs'));
    expect(host.stdin[endedAt]).toStartWith('Answered both threads.');
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('has ended') });
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` }, 'grandchild')).toMatchObject({ decision: 'deny' });
  });

  test('a model is refused when it tries to start a responsibility itself', async ($, on) => {
    const host = dueHost(on);
    await start($, host);
    expect(await $.agent.spawn({ prompt: 'go', subagentType: `${PLUGIN}:resp-my-prs`, description: 'sneaky' })).toMatchObject({
      deny: expect.stringContaining('Only the heartbeat')
    });
  });
});
