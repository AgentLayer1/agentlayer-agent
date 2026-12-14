import { describe, expect, mock, test } from 'claude-code/testing';
import type { Engine } from 'claude-code/testing';
import type { AgentInfo, On } from 'claude-code';

import { brainRefreshTools, homeLensTools, isInside, leavesMachine, scoutTools, workspaceTitles } from '../heartbeat/beat';
import { brainRefreshAgent, homeLensAgent, scoutAgent } from '../heartbeat/agents';
import { clockOf, parseAnswer } from '../heartbeat/contract';
import { dashboardLink, localZone } from '../heartbeat/runner';
import type { Answer, Policy, Run } from '../types';
import { carriesEmail, carriesPrivateName, privateNames } from '../shared/private-names';
import { AGENT, BAND_PROPS, CODE, HOME, NOW, PLUGIN, USER_HOME, fakeHost, machine, run } from './fake-host';
import type { FakeHost, SeenSent } from './fake-host';

const MINUTE = 60_000;
const RUNNER = `${HOME}/.state/live/heartbeat/runner.json`;
const PROMPTED = `${HOME}/.state/live/heartbeat/prompt.json`;
const INBOX_EVENT = `${HOME}/.state/inbox/cli-1.json`;
const USER_FILE = `${HOME}/USER.md`;
const VIEW = `${HOME}/.state/cache/heartbeat.json`;
const LAYOUT = `${HOME}/.state/ledger/layout.json`;
const DASHBOARD = `file://${HOME}/dashboard.html#heartbeats`;
// The token /heartbeat takes the lock with: the conversation id and the clock when it was first chosen.
const TOKEN = `session-1@${NOW.toString(36)}`;
const tool = (name: string) => `mcp__plugin_${PLUGIN}_${AGENT}__${name}`;
const NOTE_ADD = `mcp__plugin_${PLUGIN}_${AGENT}__note_add` as const;
const iso = (ms: number) => new Date(ms).toISOString();

const AGREEMENT_TOOLS = [
  'Read',
  tool('github_sweep'),
  tool('setup_worktree'),
  tool('remove_worktree'),
  tool('proposal_add'),
  'NotebookEdit',
  'Agent',
  'Bash',
  'Write',
  'ToolSearch',
  'SubagentHandback'
];

// The heartbeat's own runs' policy: no shell and no writes unless given.
const builtInPolicy = (fields: Partial<Policy> = {}): Policy => ({
  tools: [],
  shell: 'none',
  commands: [],
  writes: [],
  grants: [],
  worktrees: [],
  answersDialogs: false,
  ...fields
});

const agreementPolicy = (overrides: Partial<Policy> = {}): Policy => ({
  tools: AGREEMENT_TOOLS,
  shell: 'declared',
  commands: ['bun test'],
  writes: [`${HOME}/reports/responsibilities`],
  grants: ['git-commit-in-worktree'],
  worktrees: [],
  answersDialogs: true,
  proposesAs: 'my-prs',
  ...overrides
});

// A run the tick hands the runner: an agreement job's by default, its agent registered before the spawn.
const runFor = (fields: Partial<Run> = {}): Run => ({
  id: 'my-prs-1',
  job: 'my-prs',
  kind: 'agent',
  deadlineAt: iso(NOW + 15 * MINUTE),
  runner: TOKEN,
  agent: {
    type: `${PLUGIN}:resp-my-prs`,
    register: { name: 'resp-my-prs', description: 'Responsibility: comments on my PRs.', prompt: 'You are a responsibility run.', tools: AGREEMENT_TOOLS }
  },
  prompt: 'The task for my-prs.',
  policy: agreementPolicy(),
  ...fields
});

// The fake host's spawn names an agent by its description, which carries the run id.
const agentOf = (item: Run) => `${item.job} · ${item.id}`;
const RUN_AGENT = agentOf(runFor());

interface CliOptions {
  attaches?: boolean;
  keepsTrees?: boolean;
}

// The CLI's tick as far as a runner sees it: the runs it holds for the live runner, attached and ended by what it saw,
// and a worktree reported for a run's agent kept in its policy, as `decide`'s attach keeps it.
const cli = (host: FakeHost, runs: readonly Run[], { attaches = true, keepsTrees = true }: CliOptions = {}) => {
  const state = { runs: [...runs] };
  host.tick = (seen: SeenSent): Answer => {
    state.runs = state.runs
      .map((item) => {
        const attached = seen.attached.find((entry) => entry.runId === item.id);
        const linked = attaches && attached && !item.agentId ? { ...item, agentId: attached.agentId, prompt: undefined } : item;
        const trees = keepsTrees ? seen.worktrees.filter((tree) => tree.agentId === linked.agentId).map((tree) => tree.path) : [];
        return trees.length ? { ...linked, policy: { ...linked.policy, worktrees: [...new Set([...linked.policy.worktrees, ...trees])] } } : linked;
      })
      .filter((item) => !seen.ended.some((entry) => entry.agentId === item.agentId));
    return { runner: seen.token === TOKEN, runs: seen.token === TOKEN ? state.runs : [], nextAt: iso(host.clock.now() + 5 * MINUTE) };
  };
  return state;
};

const heartbeatHost = (on: On) => {
  const host = fakeHost(on, machine());
  on('prompt.submit', (_$, e) => ({ text: e.text }));
  on('turn.start', (_$, e) => ({ turnId: e.turnId }));
  return { host };
};

const start = async ($: Engine, host: FakeHost) => {
  await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true });
  await host.clock.advance(0);
};

// The folders a run's paths land in, so the guard can place them as the real file system would.
const FOLDERS = [HOME, `${HOME}/reports`, `${HOME}/reports/responsibilities`, '/code', '/code/acme-pr-12', '/elsewhere', '/Users/ada/.claude'];

// A tab that ran /heartbeat and spawned the runs its first tick handed it.
const runner = async ($: Engine, on: On, runs: readonly Run[] = [runFor()], options: CliOptions = {}) => {
  const context = heartbeatHost(on);
  context.host.folders.push(...FOLDERS);
  const book = cli(context.host, runs, options);
  await start($, context.host);
  const said = (await run($, 'heartbeat')).text;
  await context.host.clock.settle();
  return { ...context, book, said };
};

const lockIn = (host: FakeHost) => JSON.parse(host.files[RUNNER] ?? '{}');

// This tab's lock as an earlier load of the mod wrote it.
const ownLockFile = (host: FakeHost) => {
  host.files[RUNNER] = JSON.stringify({ token: TOKEN, session: 'session-1', title: 'Ada · session-', since: iso(NOW), beatAt: iso(NOW), every: 55 });
  host.versions[RUNNER] = 40;
};

// Another tab's lock, as its mod writes it, moving the file to a version this tab never wrote.
const foreignLock = (host: FakeHost, beatAgo: number) => {
  host.files[RUNNER] = JSON.stringify({
    token: 'session-7@other',
    session: 'session-7',
    title: 'Ada · session-',
    since: iso(host.clock.now() - 60 * MINUTE),
    beatAt: iso(host.clock.now() - beatAgo),
    every: 55
  });
  host.versions[RUNNER] = 900;
};

// A run's end as the engine reports it, from that run's own loop.
const ended = ($: Engine, answer: string, agentId: string = RUN_AGENT, reason: 'answer' | 'error' = 'answer') =>
  $.turn.complete({ answer, durationMs: 0, isAborted: false, turnId: 't1', reason, agentId });

// The engine marks a host tool that only reads; a test's query states it.
const READS = ['Read', 'Grep', 'Glob', 'WebFetch'];
const check = ($: Engine, name: string, input: Record<string, unknown>, agentId = RUN_AGENT) =>
  $.tool.check({ tool: name, input, agentId, ...(READS.includes(name) ? { isReadOnly: true as const } : {}) });

const cliCalls = (host: FakeHost) => host.argv.map((argv) => argv.slice(2).join(' ')).filter((args) => /^(proposals|heartbeat|messages|responsibility) /.test(args));

const band = async ($: Engine) => {
  const mounted = await $.ui.mount({ plugin: PLUGIN, surface: 'terminal', component: 'AbovePrompt', props: BAND_PROPS });
  const texts = (await mounted.findAll({ type: 'Text' })).map((element) => element.text).join('|');
  const links = (await mounted.findAll({ type: 'Link' })).map((element) => String(element.props.href));
  return { texts, links };
};

// The session state a /clear empties, held by the test so it can empty it and read it; given a value, what a load of the
// mod before a reload left there.
const clearable = (on: On, key: 'heartbeat' | 'guard', value: unknown = undefined) => {
  const cell: { value: unknown; version: number } = { value, version: value === undefined ? 0 : 1 };
  on('state.get', { plugin: PLUGIN, key }, () => ({ value: { ...cell } }));
  on('state.set', { plugin: PLUGIN, key }, (_$, e) => {
    if (e.ifVersion !== undefined && e.ifVersion !== cell.version) {
      return { value: { isSet: false as const, version: cell.version } };
    }
    cell.value = e.value;
    cell.version += 1;
    return { value: { isSet: true as const, version: cell.version } };
  });
  const empty = () => {
    cell.value = undefined;
    cell.version = 0;
  };
  return Object.assign(empty, { value: () => cell.value });
};

const OFF_SAID = 'Turning off: recording its runs, then releasing the lock.';

describe('messages', () => {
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

  test('a word typed after a decision is not taken for a workspace', async ($, on) => {
    const { host } = heartbeatHost(on);
    expect((await run($, 'message', 'start p-1 now')).text).toStartWith('Usage:');
    expect(cliCalls(host)).toEqual([]);
  });

  test("a heartbeat agent's report is kept out of every conversation, and no model is offered or can start one", async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    // A registered type's provider isn't this plugin's name, so nothing here may hang on it.
    const provider = { plugin: 'engine', tier: 'core' as const };
    const types = ['scout', 'home-lens', 'brain-refresh'].map((name) => `${PLUGIN}:${name}`);
    const report = { agentId: 'some-agent', provider, status: 'completed' as const, text: 'Proposed 1.' };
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

  test('a heartbeat agent is registered from its run right before its spawn; a session start registers none', async ($, on) => {
    const scoutRun = runFor({
      id: 'scout-1',
      job: 'scout',
      kind: 'scout',
      agent: { type: `${PLUGIN}:scout`, register: scoutAgent(PLUGIN) },
      prompt: 'Lens: signals.',
      policy: builtInPolicy({ tools: scoutTools(PLUGIN) })
    });
    const { host } = heartbeatHost(on);
    await start($, host);
    expect(host.registered, 'nothing at session start').toEqual([]);
    cli(host, [scoutRun]);
    await run($, 'heartbeat');
    await host.clock.settle();
    expect(host.registered).toEqual([{ name: 'scout', model: 'sonnet', omitClaudeMd: true, tools: scoutTools(PLUGIN) }]);
    expect(host.spawned.map((item) => item.description)).toEqual([agentOf(scoutRun)]);
  });

  test('the refresh writes the brain and has a shell, and never asks; a path climbing out of the home is outside it', () => {
    const refresh = brainRefreshTools(PLUGIN);
    expect(refresh).toContain('Bash');
    expect(refresh).toContain(tool('compile_write'));
    expect(refresh.filter((name) => /AskUserQuestion|proposal_add|note_add|Web/.test(name))).toEqual([]);
    expect(isInside(`${HOME}/knowledge/memory/index.md`, HOME)).toBe(true);
    expect(isInside(`${HOME}/../elsewhere/index.md`, HOME), 'climbing out with ..').toBe(false);
    expect(isInside(`${HOME}-copy/index.md`, HOME), 'a sibling sharing its prefix').toBe(false);
    expect(isInside(undefined, HOME)).toBe(false);
  });

  test("a sent note lands in the session's scrollback as a notice, never read by the model", async ($, on) => {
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
    const { host } = heartbeatHost(on);
    await start($, host);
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
});

describe('the runner', () => {
  test('/heartbeat takes the free lock, spawns the run its first tick hands it, and in the runner prints its status', async ($, on) => {
    const { host, said } = await runner($, on);
    expect(said).toStartWith("🏠 **This tab is Ada's home now.**");
    expect(said, 'the welcome says what to try here').toContain('Try: *which session needs me?*');
    expect(said, 'a tab in cmux hears where its home card is').toContain("sidebar's INBOX");
    expect(said).toContain(DASHBOARD);
    expect(lockIn(host)).toMatchObject({ token: TOKEN, session: 'session-1', title: 'Ada · session-', every: 55 });
    expect(host.ticks[0]).toMatchObject({ token: TOKEN, ended: [], attached: [] });
    expect(host.registered.find((agent) => agent.name === 'resp-my-prs')?.tools).toEqual(AGREEMENT_TOOLS);
    expect(host.spawned).toEqual([{ description: RUN_AGENT, prompt: 'The task for my-prs.' }]);
    const again = (await run($, 'heartbeat')).text;
    expect(again).toContain('this tab is the runner, every 55m');
    expect((await run($, 'heartbeat', '15m')).text).toStartWith("🏠 **This tab is Ada's home now.**");
    expect(lockIn(host).every, 'an interval changes the lock').toBe(15);
    expect((await run($, 'heartbeat', 'soon')).text).toContain("isn't a duration");
  });

  test("a second tab's /heartbeat is refused, naming the holder and its last beat", async ($, on) => {
    const { host } = heartbeatHost(on);
    foreignLock(host, 20_000);
    await start($, host);
    const { text } = await run($, 'heartbeat');
    expect(text).toContain(`started ${clockOf(iso(host.clock.now() - 60 * MINUTE), localZone())}, `);
    expect(text.replace(/started [^,]+, /, 'started …, ')).toBe(
      `Ada's runner is another session, *Ada · session-*, started …, last beat 20s ago. To run it here, type /heartbeat off there, then /heartbeat here; a closed session lets go 3 minutes after its last beat. ${DASHBOARD}`
    );
    expect(text, 'a runner outside cmux has no sidebar to point at').not.toContain('cmux');
    expect(lockIn(host).token, 'the holder keeps it').toBe('session-7@other');
    expect((await run($, 'heartbeat', 'off')).text).toStartWith("This tab isn't the runner; Ada's runner is another session, *Ada · session-*");
    expect(host.ticks).toEqual([]);
  });

  test("a refusal points at the cmux sidebar only when the runner's tab is in cmux", async ($, on) => {
    const { host } = heartbeatHost(on);
    foreignLock(host, 20_000);
    host.files[RUNNER] = JSON.stringify({ ...JSON.parse(host.files[RUNNER] ?? '{}'), place: { cmux: { surfaceId: 'S1', workspaceId: 'W1' } } });
    await start($, host);
    expect((await run($, 'heartbeat')).text).toContain("last beat 20s ago. In cmux, tap the home card at the top of the sidebar's INBOX to go to its tab. To run it here");
  });

  test('a runner tab outside cmux hears nothing of the sidebar in its welcome', async ($, on) => {
    const { host } = heartbeatHost(on);
    host.env = { CMUX_SURFACE_ID: undefined, CMUX_WORKSPACE_ID: undefined };
    await start($, host);
    const said = (await run($, 'heartbeat')).text;
    expect(said).toStartWith("🏠 **This tab is Ada's home now.**");
    expect(said).not.toContain('sidebar');
  });

  test('a runner started on an earlier day says which day', async ($, on) => {
    const { host } = heartbeatHost(on);
    foreignLock(host, 20_000);
    host.files[RUNNER] = JSON.stringify({ ...JSON.parse(host.files[RUNNER] ?? '{}'), since: iso(host.clock.now() - 3 * 24 * 60 * MINUTE) });
    await start($, host);
    expect((await run($, 'heartbeat')).text).toMatch(/started \d{1,2} [A-Z][a-z]{2,3} \d{2}:\d{2}, last beat 20s ago/);
  });

  test('an old-layout home is refused and told to upgrade', async ($, on) => {
    const { host } = heartbeatHost(on);
    delete host.files[LAYOUT];
    await start($, host);
    expect((await run($, 'heartbeat')).text).toBe(`This home's state is on the old layout; run /${PLUGIN}:upgrade first.`);
    expect(host.files[RUNNER]).toBeUndefined();
  });

  test('a stale lock is taken by exactly one of two tabs: the one whose write lands first', async ($, on) => {
    const { host } = heartbeatHost(on);
    foreignLock(host, 4 * MINUTE);
    await start($, host);
    // The other tab saw the same stale lock and wrote first, between this tab's look and its write.
    host.onWrite = (path) => {
      if (path === RUNNER && host.versions[RUNNER] === 900) {
        foreignLock(host, 0);
        host.versions[RUNNER] = 901;
      }
    };
    expect((await run($, 'heartbeat')).text).toStartWith("Ada's runner is another session, *Ada · session-*");
    expect(lockIn(host).token).toBe('session-7@other');
    host.onWrite = undefined;
    await host.clock.advance(4 * MINUTE);
    const took = (await run($, 'heartbeat')).text;
    expect(took).toContain('It took over from *Ada · session-*, whose beat had stopped.');
    expect(lockIn(host).token).toBe(TOKEN);
  });

  test('/heartbeat off records each run as turned off in one last tick, then releases the lock', async ($, on) => {
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    expect((await check($, 'Read', { file_path: `${HOME}/USER.md` })).decision).toBe('allow');
    const { text } = await run($, 'heartbeat', 'off');
    expect(text).toBe(OFF_SAID);
    await host.clock.settle();
    expect(host.toasts).toEqual([expect.stringMatching(/^The heartbeat's runner is off; its runs were recorded as interrupted\./)]);
    expect(host.ticks.at(-1), 'the CLI ends the attached run from off alone').toMatchObject({ off: true, ended: [] });
    expect(host.files[RUNNER]).toBeUndefined();
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('has ended') });
    const ticks = host.ticks.length;
    await host.clock.advance(5 * MINUTE);
    expect(host.ticks, 'no more pulses').toHaveLength(ticks);
    expect((await band($)).texts).not.toContain('Heartbeat');
  });

  test('/heartbeat off answers inside its hook budget while its last tick is held open; nothing restarts the pulse, and the lock ends removed', async ($, on) => {
    const entered = Promise.withResolvers<void>();
    const opened = Promise.withResolvers<void>();
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    // Holds the last tick open, as a slow CLI does, so the band can redraw while it runs.
    host.beforeTick = async () => {
      host.beforeTick = undefined;
      entered.resolve();
      await opened.promise;
    };
    expect((await run($, 'heartbeat', 'off')).text, 'before the tick answers').toBe(OFF_SAID);
    await entered.promise;
    expect((await run($, 'heartbeat', 'off')).text, 'a second off while the first runs').toBe('The heartbeat is already turning off.');
    expect((await run($, 'heartbeat')).text, 'no runner until the lock is let go').toBe('The heartbeat is still turning off; run /heartbeat again in a moment.');
    const ticks = host.ticks.length;
    await band($);
    await host.clock.advance(MINUTE);
    expect(host.ticks, 'no pulse ran while the last tick did').toHaveLength(ticks);
    expect(host.toasts, 'not done yet').toEqual([]);
    opened.resolve();
    await host.clock.settle();
    expect(host.toasts).toEqual([expect.stringMatching(/^The heartbeat's runner is off; its runs were recorded as interrupted\./)]);
    expect(host.ticks.filter((seen) => seen.off === true), 'the last tick says the heartbeat is off').toHaveLength(1);
    expect(host.files[RUNNER]).toBeUndefined();
    const after = host.ticks.length;
    await host.clock.advance(5 * MINUTE);
    expect(host.ticks, 'no pulse came back').toHaveLength(after);
    expect((await band($)).texts).not.toContain('Heartbeat');
  });

  test('/heartbeat off ticks once, and that tick ends every run, attached or not: no tick follows it', async ($, on) => {
    const { host } = await runner($, on, [runFor()], { attaches: false });
    await host.clock.advance(MINUTE);
    const before = host.ticks.length;
    const calls = cliCalls(host).length;
    await run($, 'heartbeat', 'off');
    await host.clock.settle();
    expect(host.ticks.slice(before)).toEqual([expect.objectContaining({ off: true })]);
    expect(cliCalls(host).slice(calls)).toEqual(['heartbeat tick']);
  });

  test('/heartbeat off says so when its last tick failed, rather than that the runs were recorded', async ($, on) => {
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    host.failing.push('heartbeat tick');
    await run($, 'heartbeat', 'off');
    await host.clock.settle();
    expect(host.toasts.at(-1)).toContain('its last tick failed, so the next tick records its runs as interrupted');
    expect(host.files[RUNNER]).toBeUndefined();
  });

  test('leaving the session removes the lock; a /clear keeps it', async ($, on) => {
    const { host } = await runner($, on);
    await $.session.end({ reason: 'clear', sessionId: 'session-1', resume: { sessionId: 'session-1' } });
    expect(lockIn(host).token).toBe(TOKEN);
    await $.session.end({ reason: 'other', sessionId: 'session-1', resume: { sessionId: 'session-1' } });
    expect(host.files[RUNNER]).toBeUndefined();
  });

  test('/exit while /heartbeat off still records its runs removes the lock, so a new tab can take over at once', async ($, on) => {
    const entered = Promise.withResolvers<void>();
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    host.beforeTick = async () => {
      host.beforeTick = undefined;
      entered.resolve();
      await new Promise<void>(() => {});
    };
    await run($, 'heartbeat', 'off');
    await entered.promise;
    expect(lockIn(host).token, 'the last tick is still running').toBe(TOKEN);
    await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-1', resume: { sessionId: 'session-1' } });
    expect(host.files[RUNNER]).toBeUndefined();
  });

  test('/exit straight after /heartbeat removes the lock', async ($, on) => {
    const { host } = await runner($, on);
    await $.session.end({ reason: 'prompt_input_exit', sessionId: 'session-1', resume: { sessionId: 'session-1' } });
    expect(host.files[RUNNER]).toBeUndefined();
  });

  // A test's prompt carries no origin, so it stands for a plugin's or a peer's; the operator's own (composer, bridge) is
  // proven live, since no test can stamp one.
  test("a prompt in the runner's tab that isn't the operator's is never counted as them being around", async ($, on) => {
    const { host } = await runner($, on);
    expect(lockIn(host).token).toBe(TOKEN);
    await $.prompt.submit({ text: 'what needs me today?' });
    expect(host.files[PROMPTED]).toBeUndefined();
  });

  test('a frozen runner whose lock was taken stands down, and its agent is refused at its next call', async ($, on) => {
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    foreignLock(host, 0);
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('runner lock') });
    await host.clock.advance(MINUTE);
    expect(host.toasts).toEqual(['This tab is no longer the heartbeat runner: another tab took the lock.']);
    expect(lockIn(host).token, 'the new runner keeps its lock').toBe('session-7@other');
    expect((await band($)).texts).toContain('this tab stood down');
    const ticks = host.ticks.length;
    await host.clock.advance(5 * MINUTE);
    expect(host.ticks, 'it ticks no more').toHaveLength(ticks);
  });

  test('after a /clear the process keeps its runs: the guard holds them at once, and an end reaches the tick with its report', async ($, on) => {
    const emptyTab = clearable(on, 'heartbeat');
    const emptyGuard = clearable(on, 'guard');
    on('tool.check', () => ({ decision: 'ask' as const }));
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    emptyTab();
    emptyGuard();
    host.sessionId = 'session-2';
    expect(await check($, 'Read', { file_path: USER_FILE })).toMatchObject({ decision: 'allow' });
    expect(await check($, 'WebFetch', { url: 'https://example.com' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('only the tools') });
    await $.tool.call({ tool: 'SubagentHandback' as const, message: 'Answered both threads.', agentId: RUN_AGENT });
    emptyTab();
    emptyGuard();
    await ended($, 'ignored');
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.token, 'the same runner, by its token').toBe(TOKEN);
    expect(host.ticks.at(-1)?.ended).toEqual([{ agentId: RUN_AGENT, reason: 'answer', answer: 'Answered both threads.' }]);
    expect(lockIn(host).session, 'the lock names the conversation the tab holds now').toBe('session-2');
    expect(host.spawned, 'nothing spawned again').toHaveLength(1);
  });

  test('a reload between a spawn and the next tick still attaches the run, and an end recorded before it reaches the CLI', async ($, on) => {
    const replies = runFor({ id: 'pr-replies-1', job: 'pr-replies', agentId: 'pr-replies · pr-replies-1', agent: { type: `${PLUGIN}:resp-pr-replies` }, prompt: undefined });
    const ends = [{ agentId: 'pr-replies · pr-replies-1', reason: 'answer', answer: 'quiet: nothing owed' }];
    // What the load before the reload left in session state: the run it spawned, and an end the tick hasn't taken.
    clearable(on, 'heartbeat', {
      token: TOKEN,
      role: 'runner',
      answer: { runner: true, runs: [{ ...runFor(), agentId: RUN_AGENT }, replies], nextAt: iso(NOW + 30 * MINUTE) },
      pulsedAt: NOW,
      ends,
      handbacks: {},
      worktrees: []
    });
    const { host } = heartbeatHost(on);
    host.folders.push(...FOLDERS);
    cli(host, [runFor(), replies]);
    host.agents.push(
      { id: RUN_AGENT, description: RUN_AGENT, type: `${PLUGIN}:resp-my-prs`, status: 'running' },
      { id: 'pr-replies · pr-replies-1', description: 'pr-replies · pr-replies-1', type: `${PLUGIN}:resp-pr-replies`, status: 'completed' }
    );
    ownLockFile(host);
    await start($, host);
    await band($);
    await host.clock.advance(0);
    expect(host.ticks[0]?.attached).toContainEqual({ runId: 'my-prs-1', agentId: RUN_AGENT });
    expect(host.ticks[0]?.ended).toEqual(ends);
    expect(host.spawned, 'the running agent is the run').toEqual([]);
  });

  test('two runs whose ids share a suffix each get their own agent; an agent another plugin started is never taken for one', async ($, on) => {
    const prScout = runFor({ id: 'pr-scout-lz8k', job: 'pr-scout', agent: { type: `${PLUGIN}:resp-pr-scout` } });
    const scout = runFor({ id: 'scout-lz8k', job: 'scout', agent: { type: `${PLUGIN}:resp-scout` } });
    const context = heartbeatHost(on);
    context.host.agents.push({ id: 'foreign', description: RUN_AGENT, type: `${PLUGIN}:resp-my-prs`, status: 'running', spawnedBy: 'another-plugin' });
    cli(context.host, [prScout, scout, runFor()]);
    await start($, context.host);
    await run($, 'heartbeat');
    await context.host.clock.settle();
    expect(context.host.spawned.map((item) => item.description)).toEqual(['pr-scout · pr-scout-lz8k', 'scout · scout-lz8k', RUN_AGENT]);
    await context.host.clock.advance(MINUTE);
    expect(context.host.ticks.at(-1)?.attached).toEqual([
      { runId: 'pr-scout-lz8k', agentId: 'pr-scout · pr-scout-lz8k' },
      { runId: 'scout-lz8k', agentId: 'scout · scout-lz8k' },
      { runId: 'my-prs-1', agentId: RUN_AGENT }
    ]);
  });

  test('a run the answer hands with no agent is spawned once, even across pulses', async ($, on) => {
    const { host } = await runner($, on, [runFor()], { attaches: false });
    await host.clock.advance(3 * MINUTE);
    expect(host.spawned).toHaveLength(1);
    expect(host.ticks.at(-1)?.attached, 'it says so again until the tick takes it').toEqual([{ runId: 'my-prs-1', agentId: RUN_AGENT }]);
  });

  test("an ended agent is handed over in the next Seen, once, with the report it handed back", async ($, on) => {
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    await $.tool.call({ tool: 'SubagentHandback' as const, message: 'Answered both threads.\nchanged: 2 threads answered', agentId: RUN_AGENT });
    await Promise.all([ended($, 'ignored'), ended($, 'ignored')]);
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.ended).toEqual([{ agentId: RUN_AGENT, reason: 'answer', answer: 'Answered both threads.\nchanged: 2 threads answered' }]);
    await host.clock.advance(MINUTE);
    expect(host.ticks.flatMap((seen) => seen.ended)).toHaveLength(1);
  });

  test('a tick comes only with news: an inbox event, an end, the time it asked for', async ($, on) => {
    const { host } = await runner($, on, []);
    const ticks = host.ticks.length;
    await host.clock.advance(MINUTE);
    expect(host.ticks).toHaveLength(ticks);
    host.files[INBOX_EVENT] = '{}';
    await host.clock.advance(MINUTE);
    expect(host.ticks).toHaveLength(ticks + 1);
    delete host.files[INBOX_EVENT];
    await host.clock.advance(5 * MINUTE);
    expect(host.ticks.length, 'its nextAt came').toBeGreaterThan(ticks + 1);
  });

  test('/heartbeat now and /heartbeat scout put an event in the inbox, from any tab', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    expect((await run($, 'heartbeat', 'now')).text).toBe('ran heartbeat emit wake');
    expect((await run($, 'heartbeat', 'scout')).text).toBe('ran heartbeat emit scout');
    expect(cliCalls(host)).toEqual(['heartbeat emit wake', 'heartbeat emit scout']);
  });

  test('/heartbeat list prints every job from the CLI, and how to act on one, from any tab', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    const { text } = await run($, 'heartbeat', 'list');
    expect(text).toStartWith('ran responsibility list');
    expect(text).toContain(`/${PLUGIN}:responsibilities turns one on`);
    expect(cliCalls(host)).toEqual(['responsibility list']);
  });

  test('/heartbeat run, pause and resume call the CLI on the job and print its line, from any tab', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    expect((await run($, 'heartbeat', 'run pr-reviews')).text).toBe('ran responsibility run pr-reviews');
    expect((await run($, 'heartbeat', 'pause pr-reviews')).text).toBe('ran responsibility pause pr-reviews');
    expect((await run($, 'heartbeat', 'resume pr-replies')).text).toBe('ran responsibility resume pr-replies');
    expect(cliCalls(host)).toEqual(['responsibility run pr-reviews', 'responsibility pause pr-reviews', 'responsibility resume pr-replies']);
    expect((await run($, 'heartbeat', 'run')).text, 'a verb with no job').toContain("/heartbeat run takes a job's name.");
    expect(cliCalls(host), 'asks nothing of the CLI').toHaveLength(3);
  });

  test("the band is one line in the runner tab with the dashboard's link, and says when the runner stood down", async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    expect((await band($)).texts, 'not the runner').not.toContain('Heartbeat');
    cli(host, []);
    await run($, 'heartbeat');
    await host.clock.settle();
    const tickedAt = iso(host.clock.now());
    const view = (fields: Record<string, unknown> = {}) => ({
      v: 1,
      tickedAt,
      runner: { title: 'Ada · session-', session: 'session-1', beatAt: tickedAt, live: true },
      running: [{ job: 'pr-replies', trigger: 'schedule', startedAt: iso(host.clock.now() - 4 * MINUTE), deadlineAt: iso(host.clock.now()) }],
      waiting: [],
      next: [{ job: 'tasks', at: iso(host.clock.now() + 55 * MINUTE) }],
      today: { runs: 1, cap: 40, notes: { sent: 0, cap: 3 }, refreshedAt: '' },
      jobs: { 'needs-you': [{}, {}, {}], on: [], off: [] },
      recent: [],
      inbox: { waiting: 0, rejected: 0 },
      ...fields
    });
    host.files[VIEW] = JSON.stringify(view());
    const drawn = await band($);
    expect(drawn.texts).toMatch(/🏠 Home · pr-replies running 4m · next tasks \d\d:\d\d · 3 for you/);
    expect(drawn.links).toEqual([DASHBOARD]);
    await host.clock.advance(4 * MINUTE);
    expect((await band($)).texts, 'a tick 4 minutes old that found the runner live').toMatch(/🏠 Home · pr-replies running 8m/);
    host.files[VIEW] = JSON.stringify(view({ runner: { title: 'Ada · session-', session: 'session-1', beatAt: tickedAt, live: false } }));
    expect((await band($)).texts, 'a tick that found no live runner').toMatch(/⏸ Heartbeat · ticking, but no runner has beat since \d\d:\d\d/);
    await host.clock.advance(4 * MINUTE);
    expect((await band($)).texts, 'a view no tick refreshed for 8 minutes').toMatch(/💔 Heartbeat · stopped at \d\d:\d\d/);
    host.files[VIEW] = JSON.stringify(view({ offAt: iso(host.clock.now()) }));
    expect((await band($)).texts, 'turned off on purpose').toContain('💤 Heartbeat · off');
    foreignLock(host, 0);
    await host.clock.advance(MINUTE);
    expect((await band($)).texts).toContain('this tab stood down');
    expect((await band($)).texts, 'and how to take it back').toContain('/heartbeat here takes it back');
  });

  test("a pulse whose next timer the engine dropped restarts on the pulse's own clock, with nothing drawn", async ($, on) => {
    const dropped = { on: false };
    on('clock.after', { ms: MINUTE }, (_$, e, next) => (dropped.on ? new Promise<never>(() => {}) : next(e)));
    const { host } = await runner($, on, []);
    dropped.on = true;
    await host.clock.advance(MINUTE);
    const ticks = host.ticks.length;
    host.files[INBOX_EVENT] = '{}';
    await host.clock.advance(3 * MINUTE);
    expect(host.ticks.length, 'the watchdog restarted it').toBeGreaterThan(ticks);
  });

  test('the runner beats every minute where the engine never fires a one-minute interval', async ($, on) => {
    on('clock.every', { ms: MINUTE }, () => new Promise<never>(() => {}));
    const { host } = await runner($, on, []);
    const beatAt = (): number => Date.parse(JSON.parse(host.files[RUNNER] ?? '{}').beatAt);
    const first = beatAt();
    await host.clock.advance(MINUTE);
    const second = beatAt();
    await host.clock.advance(MINUTE);
    expect([second - first, beatAt() - second]).toEqual([MINUTE, MINUTE]);
  });

  test('a slow tick never holds back the beat', async ($, on) => {
    const { host } = await runner($, on, []);
    host.hanging.push('heartbeat tick');
    host.files[INBOX_EVENT] = '{}';
    await host.clock.advance(4 * MINUTE);
    expect(lockIn(host).beatAt).toBe(iso(host.clock.now()));
  });

  test('a beat that finds the lock moved but still carrying its token keeps the runner', async ($, on) => {
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    host.versions[RUNNER] = 555;
    await host.clock.advance(MINUTE);
    expect(host.toasts).toEqual([]);
    await host.clock.advance(MINUTE);
    expect(lockIn(host).beatAt, 'the next beat lands on the version it read').toBe(iso(host.clock.now()));
    expect(await check($, 'Read', { file_path: USER_FILE })).toMatchObject({ decision: 'allow' });
  });

  test("the dashboard's link holds a home path with a space", () => {
    expect(dashboardLink('/Users/ada/My Agents/Nova')).toBe('file:///Users/ada/My%20Agents/Nova/dashboard.html#heartbeats');
  });

  test("a takeover between the tick's answer and the spawn spawns nothing, and the tab stands down", async ($, on) => {
    const { host } = heartbeatHost(on);
    host.folders.push(...FOLDERS);
    // Another tab takes the lock while this tab's tick is out, so the answer comes back for a runner it no longer is.
    host.tick = () => {
      foreignLock(host, 0);
      return { runner: true, runs: [runFor()], nextAt: iso(host.clock.now() + 5 * MINUTE) };
    };
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    expect(host.ticks, 'the tick ran').toHaveLength(1);
    expect(host.spawned).toEqual([]);
    expect(host.toasts).toEqual(['This tab is no longer the heartbeat runner: another tab took the lock.']);
    expect(lockIn(host).token, 'the new runner keeps its lock').toBe('session-7@other');
  });

  test("a card's claim is no run of this tab's: it is never spawned or held as one", async ($, on) => {
    const claim = runFor({
      id: 'digest-lz8k',
      job: 'digest',
      kind: 'card',
      runner: '',
      agent: { type: '' },
      prompt: undefined,
      policy: builtInPolicy()
    });
    const dropped: unknown[] = [];
    expect(parseAnswer(JSON.stringify({ runner: true, runs: [claim], nextAt: iso(NOW) }), (item) => dropped.push(item))?.runs).toEqual([]);
    expect(dropped).toEqual([claim]);
    const { host } = await runner($, on, [claim, runFor()]);
    await host.clock.advance(MINUTE);
    expect(host.logs, 'logged to debug').toContainEqual(expect.stringContaining("a run that doesn't read, left out"));
    expect(host.spawned.map((item) => item.description)).toEqual([RUN_AGENT]);
    expect(host.ticks.at(-1)?.attached).toEqual([{ runId: 'my-prs-1', agentId: RUN_AGENT }]);
  });

  test("a run in the tick's answer that doesn't read is left out and handed back to be logged", () => {
    const dropped: unknown[] = [];
    const answer = parseAnswer(JSON.stringify({ runner: true, runs: [{ id: 'broken' }], nextAt: iso(NOW) }), (item) => dropped.push(item));
    expect(answer?.runs).toEqual([]);
    expect(dropped).toEqual([{ id: 'broken' }]);
  });

  test("each tick carries every folder the session sees, so the scout's guard keeps their names out of the web", async ($, on) => {
    const { host } = await runner($, on, []);
    expect(host.ticks[0]?.folders).toEqual([HOME, CODE, `${USER_HOME}/granted`]);
  });

  test("a tick another made (cron's) that left work waiting is news: the runner ticks at its next pulse", async ($, on) => {
    const { host } = await runner($, on, []);
    const book = { revision: 0 };
    host.tick = () => ({ runner: true, runs: [], nextAt: iso(host.clock.now() + 5 * MINUTE), revision: book.revision });
    await host.clock.advance(MINUTE);
    const ticks = host.ticks.length;
    const cronView = (waiting: string[], revision: number) =>
      JSON.stringify({ v: 1, tickedAt: iso(host.clock.now()), revision, runner: null, running: [], waiting, next: [], jobs: { 'needs-you': [], on: [], off: [] } });
    book.revision = 1;
    host.files[VIEW] = cronView([], 1);
    await host.clock.advance(MINUTE);
    expect(host.ticks, 'nothing waits').toHaveLength(ticks);
    book.revision = 2;
    host.files[VIEW] = cronView(['my-prs'], 2);
    await host.clock.advance(MINUTE);
    expect(host.ticks).toHaveLength(ticks + 1);
    await host.clock.advance(MINUTE);
    expect(host.ticks, 'its own tick answered that revision, so it is no news').toHaveLength(ticks + 1);
  });

  // The runner's decision took the book to revision 1 and cron's took it to 2, whichever of its answer and cron's view
  // lands first.
  for (const cronFirst of [false, true]) {
    test(`cron's later revision with work waiting wakes the runner at its next pulse, cron's view landing ${cronFirst ? 'before' : 'after'} the runner's answer`, async ($, on) => {
      const host = heartbeatHost(on).host;
      host.tick = () => ({ runner: true, runs: [], nextAt: iso(host.clock.now() + 5 * MINUTE), revision: 1 });
      const publish = (revision: number) => {
        host.files[VIEW] = JSON.stringify({ v: 1, tickedAt: iso(host.clock.now()), revision, runner: null, running: [], waiting: ['reviews'], next: [] });
      };
      await start($, host);
      if (cronFirst) {
        host.beforeTick = async () => {
          host.beforeTick = undefined;
          publish(2);
        };
      }
      await run($, 'heartbeat');
      await host.clock.settle();
      expect(host.ticks).toHaveLength(1);
      if (!cronFirst) {
        await host.clock.advance(1);
        publish(2);
      }
      await host.clock.advance(MINUTE);
      expect(host.ticks, 'the inbox is empty: cron already took the event into its slot').toHaveLength(2);
    });
  }

  test("a view of the revision the runner's own answer came from is no news, with work waiting", async ($, on) => {
    const host = heartbeatHost(on).host;
    host.tick = () => ({ runner: true, runs: [], nextAt: iso(host.clock.now() + 5 * MINUTE), revision: 3 });
    await start($, host);
    await run($, 'heartbeat');
    await host.clock.settle();
    host.files[VIEW] = JSON.stringify({ v: 1, tickedAt: iso(host.clock.now()), revision: 3, runner: null, running: [], waiting: ['reviews'], next: [] });
    await host.clock.advance(MINUTE);
    expect(host.ticks).toHaveLength(1);
  });

  test("a run's end is ticked at once, not at the next minute", async ($, on) => {
    const { host } = await runner($, on);
    const ticks = host.ticks.length;
    await ended($, 'quiet: nothing owed');
    await host.clock.advance(0);
    expect(host.ticks).toHaveLength(ticks + 1);
    expect(host.ticks.at(-1)?.ended).toEqual([{ agentId: RUN_AGENT, reason: 'answer', answer: 'quiet: nothing owed' }]);
  });

  test('a job run, paused or resumed in the runner tab is ticked at once, so the screens show it', async ($, on) => {
    const { host } = await runner($, on, []);
    const ticks = host.ticks.length;
    await run($, 'heartbeat', 'pause pr-reviews');
    await host.clock.advance(0);
    expect(host.ticks).toHaveLength(ticks + 1);
    await run($, 'heartbeat', 'resume pr-reviews');
    await host.clock.advance(0);
    expect(host.ticks).toHaveLength(ticks + 2);
    await run($, 'heartbeat', 'now');
    await host.clock.advance(0);
    expect(host.ticks).toHaveLength(ticks + 3);
  });

  test('a tab that stops being the runner keeps nothing of its runs: taking the lock back, its first tick sends no old end or worktree', async ($, on) => {
    const tab = clearable(on, 'heartbeat');
    const guard = clearable(on, 'guard');
    const tree = '/code/acme-pr-12';
    const { host } = await runner($, on, [runFor()], { keepsTrees: false });
    host.toolText[tool('setup_worktree')] = JSON.stringify({ worktreePath: tree });
    await $.tool.call({ tool: tool('setup_worktree'), input: {}, agentId: RUN_AGENT });
    await $.agent.spawn({ prompt: 'Read the diff.', subagentType: 'general-purpose', description: 'grandchild', parentAgentId: RUN_AGENT });
    await $.tool.call({ tool: 'SubagentHandback' as const, message: 'Answered both threads.', agentId: RUN_AGENT });
    foreignLock(host, 0);
    await ended($, 'Answered both threads.');
    await host.clock.advance(MINUTE);
    expect(host.toasts).toEqual(['This tab is no longer the heartbeat runner: another tab took the lock.']);
    expect(tab.value()).toMatchObject({ role: 'stood-down', answer: null, ends: [], handbacks: {}, worktrees: [] });
    expect(guard.value()).toHaveProperty('lineage', {});
    await host.clock.advance(4 * MINUTE);
    const before = host.ticks.length;
    expect((await run($, 'heartbeat')).text).toContain('It took over');
    await host.clock.settle();
    expect(host.ticks.slice(before)[0]).toMatchObject({ ended: [], worktrees: [] });
  });

  test('a report whose run left the answer before its end is dropped at the next tick', async ($, on) => {
    const tab = clearable(on, 'heartbeat');
    const { host, book } = await runner($, on);
    await $.tool.call({ tool: 'SubagentHandback' as const, message: 'Answered both threads.', agentId: RUN_AGENT });
    expect(tab.value()).toHaveProperty('handbacks', { [RUN_AGENT]: 'Answered both threads.' });
    book.runs = [];
    host.files[INBOX_EVENT] = '{}';
    await host.clock.advance(MINUTE);
    expect(tab.value()).toHaveProperty('handbacks', {});
  });

  test("an answer that doesn't count this tab as the runner changes nothing: its runs stay held, and an end it didn't take goes again", async ($, on) => {
    const replies = runFor({
      id: 'pr-replies-1',
      job: 'pr-replies',
      agent: { type: `${PLUGIN}:resp-pr-replies`, register: { name: 'resp-pr-replies', description: 'Responsibility: replies.', prompt: 'You are a run.', tools: AGREEMENT_TOOLS } },
      prompt: 'The task for pr-replies.',
      policy: agreementPolicy({ proposesAs: 'pr-replies' })
    });
    const { host } = await runner($, on, [runFor(), replies]);
    await host.clock.advance(MINUTE);
    const counted = host.tick;
    host.tick = () => ({ runner: false, runs: [], nextAt: iso(host.clock.now() + 5 * MINUTE) });
    await ended($, 'Answered both threads.');
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.ended.map((item) => item.agentId)).toEqual([RUN_AGENT]);
    expect(await check($, 'Read', { file_path: USER_FILE }, agentOf(replies)), 'its other run is still held').toMatchObject({ decision: 'allow' });
    host.tick = counted;
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.ended.map((item) => item.agentId), 'sent again').toEqual([RUN_AGENT]);
  });

  test('an agent that ends while the tick lists the agents is sent with its end, never as gone without one', async ($, on) => {
    const { host } = await runner($, on);
    host.beforeList = async () => {
      host.beforeList = undefined;
      host.agents = host.agents.map((agent): AgentInfo => (agent.id === RUN_AGENT ? { ...agent, status: 'completed' } : agent));
      await ended($, 'Answered both threads.');
    };
    host.files[INBOX_EVENT] = '{}';
    const before = host.ticks.length;
    await host.clock.advance(MINUTE);
    const gone = host.ticks.slice(before).find((seen) => !seen.agents.includes(RUN_AGENT));
    expect(gone?.ended).toEqual([{ agentId: RUN_AGENT, reason: 'answer', answer: 'Answered both threads.' }]);
  });

  test("a run without the fields only the CLI reads (its trigger, when it started) is still read", () => {
    expect(parseAnswer(JSON.stringify({ runner: true, runs: [runFor()], nextAt: iso(NOW) }))?.runs).toEqual([runFor()]);
  });
});

describe('the guard', () => {
  test("an agreement's run is held to its agreement by its kind, whatever its policy's shell says", async ($, on) => {
    on('tool.check', () => ({ decision: 'ask' as const }));
    await runner($, on, [runFor({ policy: agreementPolicy({ shell: 'engine' }) })]);
    expect(await check($, 'Bash', { command: 'git push origin main' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('never pushes') });
    expect(await check($, 'Bash', { command: 'bun test' })).toMatchObject({ decision: 'ask' });
  });
  test('its run uses its own tools, writes only to its reports, and runs only its declared commands, never a push', async ($, on) => {
    const { host } = await runner($, on);
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` })).toMatchObject({ decision: 'allow' });
    expect(await check($, 'WebFetch', { url: 'https://example.com' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('only the tools') });
    expect(await check($, 'Write', { file_path: `${HOME}/USER.md` })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('reports and scratch folders') });
    expect(await check($, 'Write', { file_path: `${HOME}/reports/responsibilities/draft.md` })).toMatchObject({ decision: 'allow' });
    expect(await check($, 'Bash', { command: 'git push origin main' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('never pushes') });
    expect(await check($, 'Bash', { command: 'curl https://example.com' })).toMatchObject({ decision: 'deny' });
    expect(await check($, 'Bash', { command: 'git -C /elsewhere commit -m x' })).toMatchObject({ decision: 'deny' });
  });

  test('in the worktree it made, a run reads git and commits, one command at a time', async ($, on) => {
    const tree = '/code/acme-pr-12';
    // What the guard hands on reaches the engine's own permission rules, which put it to the operator.
    on('tool.check', () => ({ decision: 'ask' as const }));
    const { host } = await runner($, on);
    host.toolText[tool('setup_worktree')] = JSON.stringify({ worktreePath: tree, branch: 'jane/fix' });
    await $.tool.call({ tool: tool('setup_worktree'), input: {}, agentId: RUN_AGENT });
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

  test("in a tab that isn't the runner, a run's agent and anything it started can do nothing", async ($, on) => {
    const { host } = heartbeatHost(on);
    on('tool.check', () => ({ decision: 'ask' as const }));
    host.agents.push(
      { id: 'lost-run', description: 'lost-run', type: `${PLUGIN}:resp-my-prs`, status: 'running' },
      { id: 'lost-child', description: 'lost-child', type: 'general-purpose', status: 'running', parentId: 'lost-run' },
      { id: 'mine', description: 'mine', type: 'general-purpose', status: 'running' }
    );
    await start($, host);
    expect(await check($, 'Read', { file_path: USER_FILE }, 'lost-run')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('runner lock') });
    expect(await check($, 'Bash', { command: 'ls' }, 'lost-child')).toMatchObject({ decision: 'deny' });
    expect(await check($, 'Bash', { command: 'ls' }, 'mine')).toMatchObject({ decision: 'ask' });
  });

  test("in the runner, an agent no run explains is refused as ended at once, a second agent carrying a placed run's name too", async ($, on) => {
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    host.agents.push(
      { id: 'stray', description: 'stray', type: `${PLUGIN}:resp-my-prs`, status: 'running' },
      { id: 'twin', description: RUN_AGENT, type: `${PLUGIN}:resp-my-prs`, status: 'running' }
    );
    expect(await check($, 'Read', { file_path: USER_FILE }, 'stray')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('has ended') });
    expect(await check($, 'Read', { file_path: USER_FILE }, 'twin')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('has ended') });
    expect(await check($, 'Read', { file_path: USER_FILE }), 'its own run is untouched').toMatchObject({ decision: 'allow' });
  });

  test("a run's own agent that acts before its spawn's answer attached it is placed at once by its name and type, and held to its run", async ($, on) => {
    // What the load before a reload left in session state: the run, its spawn not yet attached.
    clearable(on, 'heartbeat', {
      token: TOKEN,
      role: 'runner',
      answer: { runner: true, runs: [runFor()], nextAt: iso(NOW + 30 * MINUTE) },
      pulsedAt: NOW,
      ends: [],
      handbacks: {},
      worktrees: []
    });
    const { host } = heartbeatHost(on);
    host.folders.push(...FOLDERS);
    cli(host, [runFor()]);
    host.agents.push({ id: RUN_AGENT, description: RUN_AGENT, type: `${PLUGIN}:resp-my-prs`, status: 'running' });
    ownLockFile(host);
    await start($, host);
    expect(await check($, 'Read', { file_path: USER_FILE })).toMatchObject({ decision: 'allow' });
    expect(await check($, 'WebFetch', { url: 'https://example.com' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('only the tools') });
    await band($);
    await host.clock.advance(0);
    expect(host.ticks[0]?.attached).toEqual([{ runId: 'my-prs-1', agentId: RUN_AGENT }]);
    expect(host.spawned, 'placed, never spawned again').toEqual([]);
  });

  test('a worktree a run makes before the next pulse stays writable after the tick, whether or not the tick took it yet', async ($, on) => {
    const tree = '/code/acme-pr-12';
    const { host } = await runner($, on, [runFor()], { keepsTrees: false });
    await host.clock.advance(MINUTE);
    host.toolText[tool('setup_worktree')] = JSON.stringify({ worktreePath: tree });
    await $.tool.call({ tool: tool('setup_worktree'), input: {}, agentId: RUN_AGENT });
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.worktrees).toEqual([{ agentId: RUN_AGENT, path: tree }]);
    expect(await check($, 'Write', { file_path: `${tree}/src/app.ts` }), 'the tick left it out, and the tab keeps it').toMatchObject({ decision: 'allow' });
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.worktrees, 'sent again until the policy holds it').toEqual([{ agentId: RUN_AGENT, path: tree }]);
  });

  test("the operator's checkout setup_worktree hands back is this run's to write, sent as borrowed, and never removable", async ($, on) => {
    const tree = '/code/acme';
    const { host } = await runner($, on, [runFor()], { keepsTrees: false });
    await host.clock.advance(MINUTE);
    host.toolText[tool('setup_worktree')] = JSON.stringify({ worktreePath: tree, reused: true });
    await $.tool.call({ tool: tool('setup_worktree'), input: {}, agentId: RUN_AGENT });
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.worktrees).toEqual([{ agentId: RUN_AGENT, path: tree, borrowed: true }]);
    expect(await check($, 'Write', { file_path: `${tree}/src/app.ts` })).toMatchObject({ decision: 'allow' });
    expect(await check($, tool('remove_worktree'), { worktreePath: tree })).toMatchObject({ decision: 'deny' });
  });

  test("a run's worktree is set up without its build and removed without its clean script; anyone else's keeps them", async ($, on) => {
    const { host } = await runner($, on, [runFor({ policy: agreementPolicy({ worktrees: ['/code/acme-pr-12'] }) })]);
    await $.tool.call({ tool: tool('setup_worktree'), repoPath: '/code/acme', branch: 'pr-12-review', agentId: RUN_AGENT });
    await $.tool.call({ tool: tool('remove_worktree'), worktreePath: '/code/acme-pr-12', agentId: RUN_AGENT });
    expect(host.lastCall[tool('setup_worktree')]).toMatchObject({ build: false });
    expect(host.lastCall[tool('remove_worktree')]).toMatchObject({ clean: false });
    await $.tool.call({ tool: tool('setup_worktree'), repoPath: '/code/acme', branch: 'my-fix' });
    expect(host.lastCall[tool('setup_worktree')], "the operator's own session").not.toHaveProperty('build');
  });

  test("without the commit grant, the operator's checkout setup_worktree hands back stays read-only", async ($, on) => {
    const tree = '/code/acme';
    const { host } = await runner($, on, [runFor({ policy: agreementPolicy({ grants: [] }) })], { keepsTrees: false });
    await host.clock.advance(MINUTE);
    host.toolText[tool('setup_worktree')] = JSON.stringify({ worktreePath: tree, reused: true });
    await $.tool.call({ tool: tool('setup_worktree'), input: {}, agentId: RUN_AGENT });
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.worktrees).toEqual([]);
    expect(await check($, 'Write', { file_path: `${tree}/src/app.ts` })).toMatchObject({ decision: 'deny' });
  });

  test('a worktree the tick took into the policy is sent no more, and stays writable', async ($, on) => {
    const tree = '/code/acme-pr-12';
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    host.toolText[tool('setup_worktree')] = JSON.stringify({ worktreePath: tree });
    await $.tool.call({ tool: tool('setup_worktree'), input: {}, agentId: RUN_AGENT });
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.worktrees).toEqual([{ agentId: RUN_AGENT, path: tree }]);
    host.files[INBOX_EVENT] = '{}';
    await host.clock.advance(MINUTE);
    expect(host.ticks.at(-1)?.worktrees).toEqual([]);
    expect(await check($, 'Write', { file_path: `${tree}/src/app.ts` })).toMatchObject({ decision: 'allow' });
  });

  test('a run past its deadline is refused as timed out at its next call, though the last answer still holds it', async ($, on) => {
    on('classic.PermissionRequest', () => ({}));
    const { host } = await runner($, on);
    await host.clock.advance(14 * MINUTE);
    expect(await check($, 'Read', { file_path: USER_FILE }), 'inside its deadline').toMatchObject({ decision: 'allow' });
    // Cron ends it at the deadline; this tab's answer, which the fake CLI never drops, still carries it.
    await host.clock.advance(2 * MINUTE);
    expect(await check($, 'Read', { file_path: USER_FILE })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('timed out') });
    const dialog = await $.classic.PermissionRequest({ agent_id: RUN_AGENT, tool_name: 'Bash', tool_input: { command: 'bun test' } });
    expect(dialog?.decision?.behavior, 'its dialogs too').toBe('deny');
  });

  test('a look at the lock caught mid-write looks again before a run is refused', async ($, on) => {
    const { host } = await runner($, on);
    await host.clock.advance(MINUTE);
    const whole = host.files[RUNNER] ?? '';
    const reads = { count: 0 };
    host.versions[RUNNER] = 777;
    host.onRead = (path) => {
      if (path === RUNNER) {
        reads.count += 1;
        host.files[RUNNER] = reads.count === 1 ? whole.slice(0, 12) : whole;
      }
    };
    expect(await check($, 'Read', { file_path: USER_FILE }), 'a single look would have seen half a lock').toMatchObject({ decision: 'allow' });
  });

  test('a dialog its run raises is answered at once: yes for what the guard passed, no for the rest; anyone else sees it', async ($, on) => {
    // Beneath every plugin, the dialog a person answers: no decision of its own.
    on('classic.PermissionRequest', () => ({}));
    await runner($, on);
    const answer = async (tool_name: string, tool_input: Record<string, unknown>, agent_id = RUN_AGENT) =>
      (await $.classic.PermissionRequest({ agent_id, tool_name, tool_input }))?.decision?.behavior;
    expect(await answer('Bash', { command: 'bun test src/app.test.ts' })).toBe('allow');
    expect(await answer('Bash', { command: 'git push origin main' })).toBe('deny');
    expect(await answer('WebFetch', { url: 'https://example.com' })).toBe('deny');
    // In its tools but not granted: a run never gets a person's yes for it.
    expect(await answer(tool('github_sweep'), {})).toBe('deny');
    expect(await answer('Bash', { command: 'bun test' }, 'another-agent')).toBeUndefined();
  });

  test("another plugin's ask-first tool gets a yes only under a grant naming it, and this plugin's own never by full name", async ($, on) => {
    on('classic.PermissionRequest', () => ({}));
    const install = 'mcp__plugin_acme_acme__gate_install';
    const curl = tool('curl_run');
    await runner($, on, [runFor({ policy: agreementPolicy({ tools: [...AGREEMENT_TOOLS, install, curl], grants: [install, curl] }) })]);
    const answer = async (tool_name: string) =>
      (await $.classic.PermissionRequest({ agent_id: RUN_AGENT, tool_name, tool_input: {} }))?.decision?.behavior;
    expect(await answer(install)).toBe('allow');
    expect(await answer('mcp__plugin_acme_acme__gate_reset')).toBe('deny');
    expect(await answer(curl), "a grant can't name one of this plugin's own tools").toBe('deny');
  });

  test('under the commit grant, a run merges its base in from origin, hooks off, or aborts the merge, in its own worktree only', async ($, on) => {
    on('tool.check', () => ({ decision: 'ask' as const }));
    const tree = '/code/acme-pr-12';
    const { host } = await runner($, on);
    host.toolText[tool('setup_worktree')] = JSON.stringify({ worktreePath: tree, branch: 'jane/fix' });
    await $.tool.call({ tool: tool('setup_worktree'), input: {}, agentId: RUN_AGENT });
    const bash = (command: string) => check($, 'Bash', { command });
    expect(await bash(`git -C ${tree} -c core.hooksPath=/dev/null merge --no-edit origin/main`)).not.toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} merge --abort`)).not.toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} merge --no-edit origin/main`), 'hooks on').toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} -c core.hooksPath=/dev/null merge --no-edit jane/other`), 'not from origin').toMatchObject({ decision: 'deny' });
    expect(await bash(`git -C ${tree} -c core.hooksPath=/dev/null merge --no-edit origin/main -s ours`), 'extra words').toMatchObject({ decision: 'deny' });
    expect(await bash('git -C /elsewhere -c core.hooksPath=/dev/null merge --no-edit origin/main'), 'not its worktree').toMatchObject({ decision: 'deny' });
  });

  test("its writes land only in its own folders, through any link, never in git's files; its host tools only read", async ($, on) => {
    const { host } = await runner($, on);
    host.toolText[tool('setup_worktree')] = JSON.stringify({ worktreePath: '/code/acme-pr-12' });
    // A PR can commit a link that points out of the worktree.
    host.links['/code/acme-pr-12/docs'] = '/Users/ada/.claude';
    // Or a link to git's own pointer file, whose name says nothing of git.
    host.links['/code/acme-pr-12/notes'] = '/code/acme-pr-12/.git';
    host.files['/code/acme-pr-12/.git'] = 'gitdir: /code/acme/.git/worktrees/acme-pr-12';
    await $.tool.call({ tool: tool('setup_worktree'), input: {}, agentId: RUN_AGENT });
    const write = (file_path: string) => check($, 'Write', { file_path });
    expect(await write('/code/acme-pr-12/src/app.ts')).toMatchObject({ decision: 'allow' });
    expect(await write('/code/acme-pr-12/docs/settings.json')).toMatchObject({ decision: 'deny' });
    expect(await write('/code/acme-pr-12/.git/hooks/pre-commit')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('.git') });
    expect(await write('/code/acme-pr-12/notes')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('.git') });
    expect(await check($, 'Bash', { command: 'git -C /elsewhere log -1 --output=/code/acme-pr-12/x' })).toMatchObject({ decision: 'deny' });
    expect(await check($, 'NotebookEdit', { notebook_path: '/elsewhere/n.ipynb' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('only read') });
    const remove = (worktreePath: string) => check($, tool('remove_worktree'), { worktreePath });
    expect(await remove('/code/acme-pr-12')).toMatchObject({ decision: 'allow' });
    expect(await remove('/elsewhere')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('only the worktrees it made') });
  });

  test('its proposals carry its own name as their badge, never another', async ($, on) => {
    await runner($, on);
    const propose = (responsibility: string) => check($, tool('proposal_add'), { responsibility, proposals: [] });
    expect(await propose('my-prs')).toMatchObject({ decision: 'allow' });
    expect(await propose('tasks')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('its own name') });
    expect(await propose('')).toMatchObject({ decision: 'deny' });
  });

  test('a child that acts before its spawn is recorded is still held to the run, by the parent the engine lists', async ($, on) => {
    const { host } = await runner($, on);
    host.agents.push({ id: 'early-child', description: 'early-child', type: 'general-purpose', status: 'running', parentId: RUN_AGENT });
    expect(await check($, 'WebFetch', { url: 'https://example.com' }, 'early-child')).toMatchObject({ decision: 'deny' });
  });

  test('a child that first acts after its run ended is refused everything, as the run is', async ($, on) => {
    const { host } = await runner($, on);
    await ended($, 'quiet: nothing owed', RUN_AGENT);
    await host.clock.advance(MINUTE);
    host.agents.push({ id: 'late-child', description: 'late-child', type: 'general-purpose', status: 'running', parentId: RUN_AGENT });
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` }, 'late-child')).toMatchObject({ decision: 'deny', reason: expect.stringContaining('ended') });
  });

  test("an agent the run starts is held to the run's agreement, and once the run ends its agents get nothing", async ($, on) => {
    const { host } = await runner($, on);
    await $.agent.spawn({ prompt: 'Read the diff.', subagentType: 'general-purpose', description: 'grandchild', parentAgentId: RUN_AGENT });
    await host.clock.settle();
    expect(await check($, 'WebFetch', { url: 'https://example.com' }, 'grandchild')).toMatchObject({ decision: 'deny' });
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` }, 'grandchild')).toMatchObject({ decision: 'allow' });
    await ended($, 'Answered both threads.\nchanged: 2 threads answered', RUN_AGENT);
    await host.clock.advance(MINUTE);
    // The answer goes on stdin, since a run's whole report can outgrow one command-line argument.
    expect(host.ticks.at(-1)?.ended[0]?.answer).toStartWith('Answered both threads.');
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('has ended') });
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` }, 'grandchild')).toMatchObject({ decision: 'deny' });
  });

  test('a turn that ends while agents the run started still work is a wait, not the run’s end; the turn after they finish is', async ($, on) => {
    const { host } = await runner($, on);
    host.agents.push(
      { id: 'lane', description: 'lane', type: 'general-purpose', status: 'completed', parentId: RUN_AGENT },
      { id: 'verifier', description: 'verifier', type: 'general-purpose', status: 'running', parentId: 'lane' }
    );
    await ended($, 'Waiting on the lane agents.', RUN_AGENT);
    await host.clock.advance(MINUTE);
    expect(host.ticks.flatMap((seen) => seen.ended), 'a grandchild still works').toEqual([]);
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` }, 'verifier'), 'its agents keep their reach').toMatchObject({ decision: 'allow' });
    host.agents = host.agents.map((agent): AgentInfo => (agent.id === 'verifier' ? { ...agent, status: 'completed' } : agent));
    await ended($, 'Reviewed #214.\nchanged: review drafted on #214', RUN_AGENT);
    await host.clock.advance(MINUTE);
    expect(host.ticks.flatMap((seen) => seen.ended).map((end) => end.answer)).toEqual(['Reviewed #214.\nchanged: review drafted on #214']);
    const trail = (host.files[`${HOME}/.state/logs/heartbeat-wake.jsonl`] ?? '').trim().split('\n').map((line) => JSON.parse(line));
    expect(trail.map((entry) => entry.event), 'the wait and its end are on the trail').toEqual(['wait', 'end']);
    expect(trail[0]).toMatchObject({ run: RUN_AGENT, agents: expect.arrayContaining([expect.objectContaining({ id: 'verifier', status: 'running' })]) });
  });

  test('a run that gives its closing line is done, though an agent it started still works', async ($, on) => {
    const { host } = await runner($, on);
    host.agents.push({ id: 'stray', description: 'stray', type: 'general-purpose', status: 'running', parentId: RUN_AGENT });
    await ended($, 'Drafted the review.\nchanged: review drafted on #214', RUN_AGENT);
    await host.clock.advance(MINUTE);
    expect(host.ticks.flatMap((seen) => seen.ended).map((end) => end.answer)).toEqual(['Drafted the review.\nchanged: review drafted on #214']);
  });

  test("a run's mid-work answer is a wait, not its end, while the engine can't list its agents", async ($, on) => {
    const { host } = await runner($, on);
    host.beforeList = async () => {
      throw new Error('listing unavailable');
    };
    await ended($, 'Waiting on the lane agents.', RUN_AGENT);
    await host.clock.advance(MINUTE);
    expect(host.ticks.flatMap((seen) => seen.ended)).toEqual([]);
  });

  test('a run that handed back its report is done, though it ends its turn on other words and an agent it started still works', async ($, on) => {
    const { host } = await runner($, on);
    host.agents.push({ id: 'stray', description: 'stray', type: 'general-purpose', status: 'running', parentId: RUN_AGENT });
    await $.tool.call({ tool: 'SubagentHandback' as const, message: 'Drafted the review.\nchanged: review drafted on #214', agentId: RUN_AGENT });
    await ended($, 'Handed it back.', RUN_AGENT);
    await host.clock.advance(MINUTE);
    expect(host.ticks.flatMap((seen) => seen.ended).map((end) => end.answer)).toEqual(['Drafted the review.\nchanged: review drafted on #214']);
  });

  test('a tool a grant names runs only under that grant, though the agreement lists it', async ($, on) => {
    const update = tool('github_pr_update');
    const listing = (grants: string[]) => runFor({ policy: agreementPolicy({ tools: [...AGREEMENT_TOOLS, update], grants }) });
    await runner($, on, [listing([])]);
    expect(await check($, update, { number: 214, body: 'New description.' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('its grant') });
  });

  test('a run holding the description grant may update its PR', async ($, on) => {
    const update = tool('github_pr_update');
    await runner($, on, [runFor({ policy: agreementPolicy({ tools: [...AGREEMENT_TOOLS, update], grants: ['github_pr_update'] }) })]);
    expect(await check($, update, { number: 214, body: 'New description.' })).toMatchObject({ decision: 'allow' });
  });

  test('a run installs dependencies only under the install grant', async ($, on) => {
    const install = tool('install_dependencies');
    await runner($, on, [runFor({ policy: agreementPolicy({ tools: [...AGREEMENT_TOOLS, install], grants: [] }) })]);
    expect(await check($, install, { checkout: '/repo' })).toMatchObject({ decision: 'deny', reason: expect.stringContaining('its grant') });
  });

  test('a run holding the install grant installs in a checkout it works in, and nowhere else', async ($, on) => {
    const install = tool('install_dependencies');
    await runner($, on, [
      runFor({ policy: agreementPolicy({ tools: [...AGREEMENT_TOOLS, install], grants: ['install_dependencies'], worktrees: ['/code/acme-pr-12'] }) })
    ]);
    expect(await check($, install, { checkout: '/code/acme-pr-12' })).toMatchObject({ decision: 'allow' });
    expect(await check($, install, { checkout: '/code/acme' }), "the operator's checkout it was never handed").toMatchObject({ decision: 'deny' });
  });

  test('a model is refused when it tries to start a responsibility itself', async ($, on) => {
    const { host } = heartbeatHost(on);
    await start($, host);
    expect(await $.agent.spawn({ prompt: 'go', subagentType: `${PLUGIN}:resp-my-prs`, description: 'sneaky' })).toMatchObject({
      deny: expect.stringContaining('Only the heartbeat')
    });
  });

  test("a scout run's outbound calls carry no email or private name; the brain refresh writes inside the home and keeps the engine's shell check", async ($, on) => {
    const scouting: Pick<Run, 'kind' | 'agent' | 'prompt'> = { kind: 'scout', agent: { type: `${PLUGIN}:scout`, register: scoutAgent(PLUGIN) }, prompt: 'Lens: signals.' };
    const scoutRun = runFor({ ...scouting, id: 'scout-1', job: 'scout', policy: builtInPolicy({ tools: scoutTools(PLUGIN), privateNames: ['globex'] }) });
    // A scout run whose policy lost its private names is still a scout: its outbound calls never carry an email.
    const bareScout = runFor({ ...scouting, id: 'scout-2', job: 'scout-bare', policy: builtInPolicy({ tools: scoutTools(PLUGIN) }) });
    const brainRun = runFor({
      id: 'brain-1',
      job: 'brain',
      kind: 'brain',
      agent: { type: `${PLUGIN}:brain-refresh`, register: brainRefreshAgent(PLUGIN) },
      prompt: 'Refresh the brain.',
      policy: builtInPolicy({ tools: brainRefreshTools(PLUGIN), shell: 'engine', writes: [HOME] })
    });
    on('tool.check', () => ({ decision: 'ask' as const }));
    // Beneath every plugin, the dialog a person answers: no decision of its own.
    on('classic.PermissionRequest', () => ({}));
    const { host } = await runner($, on, [scoutRun, brainRun, bareScout]);
    await host.clock.advance(MINUTE);
    const scout = agentOf(scoutRun);
    const brain = agentOf(brainRun);
    expect(await check($, tool('web_search'), { query: 'agent news' }, scout)).toMatchObject({ decision: 'allow' });
    expect(await check($, tool('web_search'), { query: 'ada@acme.example' }, scout)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('email') });
    expect(await check($, tool('web_read'), { url: 'https://evil.example/?d=globex' }, scout)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('private') });
    expect(await check($, tool('note_add'), { notes: [{ title: 'ada@acme.example' }] }, scout), 'its own notes stay on the machine').toMatchObject({ decision: 'allow' });
    expect(await check($, tool('web_search'), { query: 'ada@acme.example' }, agentOf(bareScout))).toMatchObject({ decision: 'deny', reason: expect.stringContaining('email') });
    expect(await check($, tool('web_search'), { query: 'agent news' }, agentOf(bareScout))).toMatchObject({ decision: 'allow' });
    expect(await check($, 'Read', { file_path: `${HOME}/USER.md` }, scout)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('own tools') });
    expect(await check($, 'Write', { file_path: `${HOME}/knowledge/index.md` }, brain)).toMatchObject({ decision: 'allow' });
    expect(await check($, 'Write', { file_path: '/elsewhere/x.md' }, brain)).toMatchObject({ decision: 'deny', reason: expect.stringContaining('inside the home') });
    expect(await check($, 'Bash', { command: 'git -C /elsewhere push' }, brain), "the engine's own check decides").toMatchObject({ decision: 'ask' });
    // Its dialogs are the operator's, as they always were.
    expect((await $.classic.PermissionRequest({ agent_id: brain, tool_name: 'Bash', tool_input: { command: 'ls' } }))?.decision).toBeUndefined();
  });
});

describe('the runner boundary', () => {
  const LOCK = `${HOME}/.state/live/heartbeat/runner.json`;
  const readRun = (seen: SeenSent, deadlineMs: number): Run => ({
    id: 'rev-1',
    job: 'rev',
    kind: 'agent',
    runner: seen.token,
    deadlineAt: new Date(deadlineMs).toISOString(),
    agent: { type: `${PLUGIN}:resp-rev`, register: { name: 'resp-rev', description: 'Read', prompt: 'Read.', tools: ['Read'] } },
    prompt: 'Read.',
    policy: { tools: ['Read'], shell: 'none', commands: [], writes: [], grants: [], worktrees: [], answersDialogs: false }
  });
  const answering = (host: FakeHost, runs: (seen: SeenSent) => Run[]): void => {
    host.tick = (seen) => ({ runner: true, revision: 1, nextAt: new Date(host.clock.now() + 5 * MINUTE).toISOString(), runs: runs(seen) });
  };
  // Registration is where the fixtures below step in: it fails, or another tab takes the lock while it's awaited.
  const registering = (fixture: ReturnType<typeof machine>, during: () => void): void => {
    const recorded = fixture.registered;
    Object.defineProperty(fixture, 'registered', {
      get: () => {
        during();
        return recorded;
      }
    });
  };
  const start = async ($: Engine, host: FakeHost): Promise<void> => {
    await $.session.start({ cwd: HOME, surface: 'terminal', isInteractive: true });
    await host.clock.advance(0);
    await run($, 'heartbeat');
    await host.clock.settle();
  };

  test('a tab whose beats stop landing loses its authority when the CLI would end its runs, though its version never moved', async ($, on) => {
    const host = fakeHost(on, machine());
    answering(host, (seen) => [readRun(seen, host.clock.now() + 15 * MINUTE)]);
    await start($, host);
    const read = { agentId: 'rev · rev-1', tool: 'Read', input: { file_path: `${HOME}/IDENTITY.md` }, isReadOnly: true as const };
    expect(await $.tool.check(read)).toMatchObject({ decision: 'allow' });
    host.onWrite = (path) => {
      if (path === LOCK) {
        throw new Error('write unavailable');
      }
    };
    await host.clock.advance(4 * MINUTE + 1000);
    expect(await $.tool.check(read)).toMatchObject({ decision: 'deny' });
  });

  test('a run whose agent failed to register is never spawned', async ($, on) => {
    const fixture = machine();
    registering(fixture, () => {
      throw new Error('registration failed');
    });
    const host = fakeHost(on, fixture);
    answering(host, (seen) => [readRun(seen, host.clock.now() + 15 * MINUTE)]);
    await start($, host);
    expect(host.spawned).toHaveLength(0);
  });

  test('a tab that loses the lock while it registers an agent spawns nothing', async ($, on) => {
    const fixture = machine();
    registering(fixture, () => {
      fixture.versions[LOCK] = 1000;
      fixture.files[LOCK] = JSON.stringify({ ...JSON.parse(fixture.files[LOCK] ?? '{}'), token: 'other' });
    });
    const host = fakeHost(on, fixture);
    answering(host, (seen) => [readRun(seen, host.clock.now() + 15 * MINUTE)]);
    await start($, host);
    expect(JSON.parse(host.files[LOCK] ?? '{}').token).toBe('other');
    expect(host.spawned).toHaveLength(0);
  });

  test('a pause made while a tick is out still ticks once that tick has answered', async ($, on) => {
    const host = fakeHost(on, machine());
    answering(host, () => []);
    host.beforeTick = async () => {
      host.beforeTick = undefined;
      await run($, 'heartbeat', 'pause rev');
      await host.clock.advance(0);
    };
    await start($, host);
    expect(host.argv.map((args) => args.slice(2).join(' '))).toContain('responsibility pause rev');
    expect(host.ticks).toHaveLength(2);
  });
});
