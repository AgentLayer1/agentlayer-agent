import { mock } from 'claude-code/testing';
import type { Engine, MockClock } from 'claude-code/testing';
import type { AgentInfo, FsStat, On, ProcessRunResult } from 'claude-code';

import { CMUX_BIN } from '../workstations/adapters/cmux/cli';
import { PAGE_CALLS, pageUrl } from '../workstations/page';
import type { Answer, Notice } from '../types';

/**
 * The plugin's name and its MCP server's key as the manifest gives them, which a test has no
 * filesystem to read; every name a test spells (commands, tools) derives from them.
 */
export const PLUGIN = 'agentlayer' as const;
export const AGENT = 'agent' as const;
export const STATS_TOOL = `mcp__${PLUGIN}__sync_stats` as const;

export const HOME = '/fixture/home';
export const USER_HOME = '/fixture/user';
export const CODE = '/fixture/code';
/**
 * How long the fake person takes to answer a question.
 */
export const QUESTION_MS = 30_000;
/**
 * How long the fake Skill tool takes, so a test can expand the skill while the call is open.
 */
export const SKILL_MS = 1_000;
export const NOW = Date.parse('2026-03-10T09:00:00+08:00');

const taskPath = (id: string): string => `${HOME}/projects/acme/tasks/${id}-fixture task.md`;

export const TASKS = [
  { id: 'ac-001', title: 'Licence fixture', status: 'active', priority: 'P1', due: '2026-03-01' },
  { id: 'ac-002', title: 'Due today fixture', status: 'open', priority: 'P2', due: '2026-03-10' },
  { id: 'ac-003', title: 'Closed fixture', status: 'done', priority: 'P0', due: '2026-02-01' },
  { id: 'ac-005', title: 'Urgent fixture', status: 'open', priority: 'P0', due: '2026-03-08' },
  { id: 'ac-006', title: 'Blocked fixture', status: 'blocked', priority: 'P0' },
  { id: 'bx-001', title: 'Acme fixture', status: 'open', priority: 'P0' }
].map((task) => ({ ...task, project: 'acme', filePath: taskPath(task.id) }));

/**
 * A fake machine: files and folders by absolute path, and the CLI's answers, mutable mid-test.
 */
export interface FakeMachine {
  files: Record<string, string>;
  folders: string[];
  /** Symbolic links: a path that leads somewhere else, as `$.fs.stat` with `resolve` follows it. */
  links: Record<string, string>;
  compilePending: { sessions: number; feedback: number; inbox: number };
  taskScan: { overdue: number; stale: number; dueSoon: number };
  brainStale: number;
  /** Environment variables a test sets or clears; any other reads as the user's home folder. */
  env: Record<string, string | undefined>;
  store: Map<string, unknown>;
  argv: string[][];
  cwd: (string | undefined)[];
  toolText: Record<string, string>;
  fsCalls: string[];
  notices: Notice[];
  toasts: string[];
  /** What `$.ui.log` wrote. */
  logs: string[];
  /** What `$.ui.copy` put on the clipboard. */
  copied: string[];
  suggestions: string[];
  commands: string[];
  /** CLI calls (`task query`) that exit 1. */
  failing: string[];
  /** CLI calls that never answer, as when the engine stops a clock mid-tick. */
  hanging: string[];
  /** The web sidebar page open in cmux, when a test opens one: the clicks waiting in its outbox, and its answers. */
  page?: { clicks: unknown[]; answers: unknown[]; url?: string; refusesWait?: boolean };
  /** The calls to cmux's tree and browser, kept apart from `argv` so the CLI calls tests read stay as they were. */
  cmuxCalls: string[][];
  /** The folder of the workspace selected in cmux, as `cmux workspace list` reports it. */
  selectedFolder?: string;
  /** The lines `cmux events` writes, each once, when the bridge starts watching. */
  events: string[];
  /** Status changes the CLI made (`task close`, `task update --status`), by task id. */
  statuses: Record<string, string>;
  /** The folder the session started in. */
  root: string;
  /** The subagents `$.agent.list()` answers; a spawn adds one running. */
  agents: AgentInfo[];
  /** What each spawn was given: its description and its prompt. */
  spawned: { description: string; prompt: string }[];
  /** The agent types the plugin registered, by name, with whether each leaves CLAUDE.md out and its tools. */
  registered: { name: string; model?: string; omitClaudeMd?: true; tools?: readonly string[] }[];
  /** What `$.session.id()` answers; a test changes it to stand for another conversation. */
  sessionId: string;
  /** What `ping` says about the folder: false outside an agent home. */
  isHome: boolean;
  /** The files a shell command writes, by the command's exact text; each gets the clock's time as its modified time. */
  shellWrites: Record<string, string[]>;
  /** Modified times by path; a file not listed was last modified at 0. */
  mtimes: Record<string, number>;
  /** Each file's version, as `$.fs.stat` answers it and `ifVersion` compares it; a file not listed stands at 1. */
  versions: Record<string, number>;
  /** Files whose version moves on past the one a write answered, as the engine's may (it reads the file's times). */
  drifting: string[];
  /** What `heartbeat tick` answers for what the runner saw, scripted by a test; left unset, no runs and the next tick in 5 minutes. */
  tick?: (seen: SeenSent) => Omit<Answer, 'revision'> & { revision?: number };
  /** What each `heartbeat tick` was handed on stdin. */
  ticks: SeenSent[];
  /** Awaited before a `heartbeat tick` answers, so a test can hold one open as a slow CLI does. */
  beforeTick?: () => Promise<void>;
  /** Awaited before `$.agent.list()` answers, so a test can end an agent while it is listed. */
  beforeList?: () => Promise<void>;
  /** Called as a file is about to be written, so a test can have another tab write it first. */
  onWrite?: (path: string) => void;
  /** Called as a file is about to be read, so a test can show it mid-write. */
  onRead?: (path: string) => void;
}

/** What the runner hands `heartbeat tick` on stdin, as the CLI's `Seen` reads it. */
export interface SeenSent {
  token: string;
  agents: string[];
  attached: { runId: string; agentId: string }[];
  ended: { agentId: string; reason: string; answer: string }[];
  workspaces: string[];
  /** Every folder the runner's session sees: its root and the directories its settings grant. */
  folders: string[];
  /** Set on the runner's last tick before `/heartbeat off` lets the lock go. */
  off?: boolean;
}

export const machine = (overrides: Partial<FakeMachine> = {}): FakeMachine => ({
  files: {
    [`${HOME}/IDENTITY.md`]: '- **Name:** Ada\n- **Emoji:** 🦊\n',
    [`${HOME}/.data/cadence.json`]: JSON.stringify({ sync: '2026-03-06T09:00:00+08:00' }),
    [`${HOME}/.state/version.json`]: JSON.stringify({ plugin: PLUGIN }),
    [`${HOME}/.state/ledger/layout.json`]: JSON.stringify({ layout: 2 })
  },
  folders: [],
  links: {},
  compilePending: { sessions: 3, feedback: 1, inbox: 0 },
  taskScan: { overdue: 7, stale: 12, dueSoon: 2 },
  brainStale: 12,
  env: {},
  store: new Map(),
  argv: [],
  cwd: [],
  toolText: {},
  fsCalls: [],
  notices: [],
  toasts: [],
  logs: [],
  copied: [],
  suggestions: [],
  commands: [],
  failing: [],
  hanging: [],
  cmuxCalls: [],
  events: [],
  statuses: {},
  root: HOME,
  agents: [],
  spawned: [],
  registered: [],
  sessionId: 'session-1',
  isHome: true,
  shellWrites: {},
  mtimes: {},
  versions: {},
  drifting: [],
  ticks: [],
  ...overrides
});

const ran = (exitCode: number, stdout: string, stderr = ''): { value: ProcessRunResult } => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false }
});

/** The address the home's sidebar page is open at, in the Dock, when a test opens it. */
export const PAGE_URL = `${pageUrl(HOME)}#host=cmux`;
const ANSWER = `${PAGE_CALLS.answer({ doc: '', n: 0, ok: true, line: '' }).split('(')[0]}(`;
const TAKE = `${PAGE_CALLS.take('').split('(')[0]}(`;
// The fake page's load id, which its answers must carry.
export const PAGE_DOC = 'doc-1';

// cmux's tree and its browser, as far as the runner's bridge reads them: a wait with nothing clicked blocks for its
// whole timeout, as cmux's does.
const fakeCmux = async (host: FakeMachine, args: string[], clock: MockClock): Promise<{ value: ProcessRunResult }> => {
  host.cmuxCalls.push(args);
  const { page } = host;
  if (args[0] === '--json' && args[1] === 'workspace') {
    const folder = host.selectedFolder ?? '/elsewhere';
    return ran(0, JSON.stringify({ workspaces: [{ id: 'W-1', selected: true, current_directory: folder }] }));
  }
  if (args[0] === '--json') {
    const surfaces = page ? [{ type: 'browser', ref: 'surface:9', url: page.url ?? PAGE_URL, dock_scope: 'global' }] : [];
    return ran(0, JSON.stringify({ active: { workspace_id: 'W-1' }, windows: [{ workspaces: [{ panes: [{ surfaces }] }] }] }));
  }
  const script = args.at(-1) ?? '';
  if (!page) {
    return ran(1, '', 'no such surface');
  }
  if (args[3] === 'goto') {
    page.url = script;
    return ran(0, 'OK');
  }
  if (args.includes('wait')) {
    if (page.refusesWait) {
      return ran(1, '', 'unknown option --function');
    }
    if (page.clicks.length === 0) {
      await clock.sleep(Number(args[args.indexOf('--timeout-ms') + 1]));
      return ran(1, '', 'timed out');
    }
    return ran(0, 'OK');
  }
  if (script.startsWith(TAKE)) {
    const asked = JSON.parse(script.slice(TAKE.length, -1));
    const mine = asked === (page.url ?? PAGE_URL).split(/[?#]/)[0];
    return ran(0, JSON.stringify(mine ? { doc: PAGE_DOC, click: page.clicks.shift() ?? null } : { doc: null }));
  }
  if (script.startsWith(ANSWER) && script.endsWith(')')) {
    page.answers.push(JSON.parse(script.slice(ANSWER.length, -1)));
    return ran(0, 'undefined');
  }
  return ran(1, '', `unknown script ${script}`);
};

const stat = (kind: FsStat['kind'], mtimeMs = 0, version = 1): { value: FsStat } => ({
  value: { kind, size: 0, mtimeMs, isLink: false, version }
});

// A real filesystem resolves '.' and '..' segments, so the fake does too.
const resolved = (path: string): string =>
  `/${path
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
    .reduce<string[]>((parts, segment) => (segment === '..' ? parts.slice(0, -1) : [...parts, segment]), [])
    .join('/')}`;

const items = (length: number): string[] => Array.from({ length }, (_unused, index) => `item-${index}`);

const cliAnswer = (host: FakeMachine, now: number, args: string, stdin?: string): { value: ProcessRunResult } => {
  if (host.failing.includes(args)) {
    return ran(1, '', `${args} failed`);
  }
  if (args === 'ping') {
    return ran(
      0,
      JSON.stringify({ ok: host.isHome, home: HOME, data: `${HOME}/.data`, timezone: 'Asia/Kuala_Lumpur' })
    );
  }
  const tasks = TASKS.map((task) => ({ ...task, status: host.statuses[task.id] ?? task.status }));
  if (args === 'task query') {
    return ran(0, JSON.stringify(tasks));
  }
  const [verb, id, flag] = args.split(' ').slice(1);
  const task = tasks.find((item) => item.id === id);
  if (args.startsWith('task ') && verb !== 'scan' && task === undefined) {
    return ran(1, '', `Task not found: ${id}`);
  }
  if (verb === 'get' && task) {
    return ran(
      0,
      JSON.stringify({
        frontmatter: task,
        description: `**Bug.** The \`${task.id}\` [fixture](https://example.com) breaks.\n\nSecond paragraph.`,
        checklist: [{ checked: true }, { checked: false }, { checked: false }, { checked: false }],
        filePath: task.filePath
      })
    );
  }
  if (verb === 'close' && id) {
    host.statuses[id] = 'done';
  }
  if (verb === 'update' && id && flag?.startsWith('--status=')) {
    host.statuses[id] = flag.slice('--status='.length);
  }
  if (args === 'compile status') {
    return ran(0, JSON.stringify({ pending: host.compilePending }));
  }
  if (args === 'task scan') {
    return ran(
      0,
      JSON.stringify({
        overdue: items(host.taskScan.overdue),
        stale: items(host.taskScan.stale),
        dueSoon: items(host.taskScan.dueSoon)
      })
    );
  }
  if (args === 'heartbeat tick') {
    const seen: SeenSent = JSON.parse(stdin ?? '{}');
    host.ticks.push(seen);
    return ran(0, JSON.stringify(host.tick?.(seen) ?? { runner: true, runs: [], nextAt: new Date(now + 5 * 60_000).toISOString(), revision: 0 }));
  }
  if (/^(heartbeat|proposals|messages|responsibility) /.test(args)) {
    return ran(0, `ran ${args}`);
  }
  if (args.startsWith('notices')) {
    return ran(0, JSON.stringify(host.notices));
  }
  if (args.startsWith('workstations sidebar act ')) {
    return ran(0, JSON.stringify({ status: 'applied', line: `ran ${args.slice('workstations sidebar act '.length)}` }));
  }
  if (args.startsWith('capture')) {
    return ran(0, JSON.stringify({ ok: true, relPath: 'knowledge/raw/inbox/fixture.md', duplicate: false }));
  }
  return ran(0, JSON.stringify({ ok: true }));
};

/**
 * Stands in for the host beneath the plugin: the plugin CLI, settings, files, clock and store.
 */
export interface FakeHost extends FakeMachine {
  clock: MockClock;
}

export const fakeHost = (on: On, host: FakeMachine = machine()): FakeHost => {
  const clock = mock.clock(on, { now: NOW });
  on('session.root', () => ({ value: host.root }));
  on('session.id', () => ({ value: host.sessionId }));
  // The files directly in a folder, as the home holds them.
  on('fs.list', (_$, e) => ({
    value: Object.keys(host.files)
      .filter((path) => path.startsWith(`${e.path}/`) && !path.slice(e.path.length + 1).includes('/'))
      .map((path) => ({ name: path.slice(e.path.length + 1), kind: 'file' as const, size: 1, mtimeMs: host.mtimes[path] ?? 0, isLink: false }))
  }));
  on('fs.exists', (_$, e) => ({ value: host.files[resolved(e.path)] !== undefined || host.folders.includes(resolved(e.path)) }));
  // Each write moves a file to a new version; one given `ifVersion` lands only while the file stands at it (0: absent).
  on('fs.write', (_$, e) => {
    const path = resolved(e.path);
    host.onWrite?.(path);
    const current = host.files[path] === undefined ? 0 : (host.versions[path] ?? 1);
    if (e.ifVersion !== undefined && e.ifVersion !== current) {
      return { value: { isSet: false, version: current } };
    }
    host.files[path] = e.text;
    const landed = Math.max(1, current) + 1;
    // A drifting file stands at another version than the write answered, as the engine says one may with no write.
    host.versions[path] = host.drifting.includes(path) ? landed + 1 : landed;
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: landed } };
  });
  on('fs.remove', (_$, e) => {
    const path = resolved(e.path);
    const current = host.files[path] === undefined ? 0 : (host.versions[path] ?? 1);
    if (e.ifVersion !== undefined && e.ifVersion !== current) {
      return { value: { isDeleted: false, version: current } };
    }
    delete host.files[path];
    delete host.versions[path];
    return { value: e.ifVersion === undefined ? undefined : { isDeleted: true, version: 0 } };
  });
  on('env.get', (_$, e) => ({ value: e.name in host.env ? host.env[e.name] : USER_HOME }));
  on('settings.read', () => ({ value: { permissions: { additionalDirectories: [CODE, '~/granted'] } } }));
  // `cmux events`: the lines a test scripts, written once, then the stream ends.
  on('process.spawn', async function* (_$, e) {
    host.cmuxCalls.push([...e.argv.slice(1)]);
    const lines = host.events.splice(0);
    if (lines.length > 0) {
      yield { stream: 'stdout' as const, text: lines.map((line) => `${line}\n`).join('') };
    }
    return { value: { code: 0, signal: null } };
  });
  on('process.run', async (_$, e) => {
    if (e.argv[0] === CMUX_BIN && (e.argv[1] === 'browser' || e.argv[1] === '--json')) {
      return fakeCmux(host, e.argv.slice(1), clock);
    }
    host.argv.push([...e.argv]);
    host.cwd.push(e.init?.cwd);
    if (e.argv[1]?.endsWith('/brain-audit.ts')) {
      return ran(0, JSON.stringify({ counts: { staleTasks: host.brainStale, oldestWaiting: '2026-01-01' } }));
    }
    const args = e.argv.slice(2).join(' ');
    // A call hangs by its verb, whatever flags follow it.
    if (host.hanging.some((verb) => args === verb || args.startsWith(`${verb} `))) {
      return new Promise<never>(() => {});
    }
    if (args === 'heartbeat tick') {
      await host.beforeTick?.();
    }
    return cliAnswer(host, clock.now(), args, e.init?.stdin);
  });
  on('fs.read', (_$, e) => {
    host.fsCalls.push(e.path);
    host.onRead?.(resolved(e.path));
    const text = host.files[resolved(e.path)];
    if (text === undefined) {
      throw new Error(`ENOENT ${e.path}`);
    }
    return { value: text };
  });
  on('fs.stat', (_$, e) => {
    host.fsCalls.push(e.path);
    // A link anywhere on the path leads where it points, as the real file system resolves it.
    const real = Object.entries(host.links).reduce(
      (path, [link, target]) => (path === link || path.startsWith(`${link}/`) ? `${target}${path.slice(link.length)}` : path),
      resolved(e.path)
    );
    const found = host.folders.includes(real)
      ? stat('dir')
      : host.files[real] !== undefined
        ? stat('file', host.mtimes[real], host.versions[real] ?? 1)
        : null;
    if (!found) {
      throw new Error(`ENOENT ${e.path}`);
    }
    return e.resolve ? { value: { ...found.value, realPath: real } } : found;
  });
  on('store.get', (_$, e) => ({ value: host.store.get(e.key) }));
  on('store.set', (_$, e) => {
    host.store.set(e.key, e.value);
    return { value: undefined };
  });
  on('store.delete', (_$, e) => {
    host.store.delete(e.key);
    return { value: undefined };
  });
  on('store.keys', () => ({ value: [...host.store.keys()] }));
  on('tool.list', () => ({ value: [{ name: STATS_TOOL, description: 'stats', mcp: true }] }));
  on('tool.call', async (_$, e) => {
    if (e.tool === 'AskUserQuestion') {
      await clock.sleep(QUESTION_MS);
    }
    if (e.tool === 'Skill') {
      await clock.sleep(SKILL_MS);
    }
    if (e.tool === 'Bash') {
      (host.shellWrites[e.command] ?? []).forEach((path) => {
        host.files[path] = host.files[path] ?? 'written';
        host.mtimes[path] = clock.now();
      });
    }
    return { result: 'ok', text: host.toolText[e.tool] ?? '{}' };
  });
  on('skill.prompt', (_$, e) => ({ text: e.text }));
  on('agent.spawn', (_$, e) => {
    // A plugin's own spawn reaches here as the Agent call it makes, its type spelled as that tool's input spells it.
    const type: unknown = e.subagentType ?? Reflect.get(e, 'subagent_type');
    host.agents.push({ id: e.description, description: e.description, type: String(type), status: 'running' });
    host.spawned.push({ description: e.description, prompt: e.prompt });
    return { model: 'fake', agentId: e.description };
  });
  on('agent.list', async () => {
    await host.beforeList?.();
    return { value: host.agents };
  });
  on('agent.register', (_$, e) => {
    host.registered.push({ name: e.name, model: e.model, omitClaudeMd: e.omitClaudeMd, tools: e.tools });
    return { value: { agent: `${PLUGIN}:${e.name}` } };
  });
  on('agent.offer', () => ({ isOffered: true }));
  on('agent.report', (_$, e) => ({ text: e.text }));
  on('turn.complete', () => ({ text: '', reason: 'answer' as const }));
  on('session.compact', (_$, e) => ({ messages: e.messages }));
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }));
  on('session.start', (_$, e) => ({ cwd: e.cwd }));
  on('command.register', (_$, e) => ({ value: { command: e.name } }));
  on('tool.register', (_$, e) => ({ value: { tool: e.name } }));
  on('ui.toast', (_$, e) => {
    host.toasts.push(e.text);
    return { value: undefined };
  });
  on('ui.copy', (_$, e) => {
    host.copied.push(e.text);
    return { value: { isCopied: true as const } };
  });
  on('prompt.suggest', (_$, e) => {
    host.suggestions.push(e.text);
    return { isShown: true };
  });
  on('prompt.autocomplete', () => ({ suggestions: [] }));
  on('command.run', (_$, e) => {
    host.commands.push(e.command);
    return {};
  });
  on('ui.log', (_$, e) => {
    host.logs.push(e.text);
    return { value: undefined };
  });
  on('ui.render', { component: 'AbovePrompt' }, () => ({ type: 'Box' as const }));
  return Object.assign(host, { clock });
};

export const run = ($: Engine, command: string, args = '') =>
  $.command.run({
    command,
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160 }
  });

export const BAND_PROPS = {
  hasSurvey: false,
  isWorking: true,
  maxRows: 12,
  bodyColumns: 120,
  scroll: { offset: 0, bodyRows: 12 },
  view: {}
};
