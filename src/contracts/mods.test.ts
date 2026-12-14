import { describe, expect, test } from 'bun:test';
import { HOME_MARKER_FILES, PLUGIN_SOURCE_ROOT, RUNTIME_DIR, agentSlug, pluginName } from '@/shared/naming';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DATA_DIR, HOME_MARKERS } from '../../mods/manuals/repo';
import { LIVE_STATUSES } from '../../mods/tasks/statuses';
import { isValidTransition } from '@/tasks/schema';
import type { TaskStatus } from '@/tasks/types';
import { MOD_FEATURES } from '../../mods/shared/catalog';
import { DEFAULT_AGENT_NAME as MODS_DEFAULT_NAME } from '../../mods/shared/agent';
import { DEFAULT_AGENT_NAME } from '@/shared/persona';
import { TASK_REF } from '@/tasks/prefix';
import { MAY_HOLD_ID, linkTaskIds } from '../../mods/tasks/link';
import { showsInRecent } from '../../mods/sidebar/paths';
import { MESSAGE_CHOICES as MOD_CHOICES } from '../../mods/heartbeat/beat';
import {
  COMMIT_GRANT,
  endsOnOutcome,
  GRANTED_TOOLS,
  parseAnswer,
  parseEvery,
  parseView,
  RUN_KINDS
} from '../../mods/heartbeat/contract';
import { GRANT } from '@/responsibilities/schema';
import { readOutcome } from '@/responsibilities/rules';
import { KINDS } from '@/responsibilities/kinds';
import { MESSAGE_CHOICES } from '@/messages/choices';
import { readRecentFiles } from '@/cmux/recent';

describe('mods', () => {
  test("the task linker's id shape is the plugin's, collision prefixes and four-digit ids included", () => {
    const ids = ['ac-001', 'hs2-001', 'ab-1234'];
    expect(ids.every((id) => new RegExp(`^${TASK_REF}$`).test(id))).toBe(true);
    expect(ids.every((id) => MAY_HOLD_ID.test(id))).toBe(true);
    const linked = linkTaskIds(ids.join(' and '), new Map(ids.map((id) => [id, `https://tasks.example/${id}`])));
    expect(ids.every((id) => linked.includes(`https://tasks.example/${id}`))).toBe(true);
  });

  test("the instruction loader marks an agent home with the runtime's own marker files", () => {
    expect(HOME_MARKERS).toEqual([...HOME_MARKER_FILES]);
  });

  test("the setup prompt looks for the runtime's own data dir", () => {
    expect(DATA_DIR).toBe(RUNTIME_DIR);
  });

  test('the setup prompt names a new agent the way the server does', () => {
    expect(MODS_DEFAULT_NAME).toBe(DEFAULT_AGENT_NAME);
  });

  test("the mods' tests spell the plugin and its server the way the manifest does", () => {
    const fakeHost = readFileSync(resolve(PLUGIN_SOURCE_ROOT, 'mods/tests/fake-host.ts'), 'utf-8');
    expect(fakeHost).toContain(`PLUGIN = '${pluginName()}'`);
    expect(fakeHost).toContain(`AGENT = '${agentSlug()}'`);
  });

  test("/task's done and cancel act on exactly the statuses the task schema can close or cancel", () => {
    const statuses: readonly TaskStatus[] = ['open', 'active', 'blocked', 'done', 'cancelled'];
    const closable = statuses.filter(
      (status) =>
        isValidTransition(status, 'cancelled') &&
        (isValidTransition(status, 'done') || isValidTransition(status, 'active'))
    );
    expect<readonly string[]>(closable).toEqual(LIVE_STATUSES);
  });

  test("no mod command shares a name with one of the plugin's skills, which the host refuses", () => {
    const skills = new Set(readdirSync(resolve(PLUGIN_SOURCE_ROOT, 'skills')));
    const commands = MOD_FEATURES.flatMap((feature) => feature.commands.map((command) => command.name));
    expect(commands.length).toBeGreaterThan(5);
    expect(commands.filter((name) => skills.has(name))).toEqual([]);
  });

  test("the sidebar refresh asks for a refresh on exactly the files the sidebar's Recent finds in a home's default layout", () => {
    const paths = [
      'USER.md',
      'roadmap.html',
      'dashboard.html',
      'notes.md',
      'projects/TASKS.md',
      'projects/acme/README.md',
      'projects/acme/tasks/ac-001.md',
      'projects/acme/tasks/archive/ac-000.md',
      'projects/acme/data.json',
      'projects/acme/node_modules/pkg/README.md',
      'projects/.obsidian/x.md',
      'reports/index.md',
      'reports/pinned.md',
      'reports/plans/spec.md',
      'reports/captures/shot.png',
      'reports/loose.md',
      'knowledge/index.md',
      'knowledge/user/profile.md',
      'knowledge/user/assets/avatar.jpg',
      'knowledge/concepts/idea.md',
      'knowledge/memory/index.md',
      'knowledge/memory/2026-03-10.md',
      'knowledge/memory/archive/decisions-2026-02.md',
      'knowledge/memory/notes.md',
      'knowledge/raw/sessions/2026-03-10.md',
      'extensions/skills/briefing.md',
      'extensions/skills/helper.ts',
      'scripts/run.md',
      '.state/cache/lint.md',
      '.claude/rules/xcode.md'
    ];
    const home = mkdtempSync(join(tmpdir(), 'recent-contract-'));
    try {
      paths.forEach((path) => {
        mkdirSync(dirname(join(home, path)), { recursive: true });
        writeFileSync(join(home, path), '');
      });
      const folders = {
        home,
        projects: join(home, 'projects'),
        reports: join(home, 'reports'),
        knowledge: join(home, 'knowledge')
      };
      const found = readRecentFiles(folders)
        .map((item) => item.path)
        .toSorted();
      expect(found.length).toBeGreaterThan(8);
      expect(paths.filter(showsInRecent).toSorted()).toEqual(found);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('the dashboard catalog lists every feature the module registers', () => {
    const register = readFileSync(resolve(PLUGIN_SOURCE_ROOT, 'mods/hooks/register.ts'), 'utf-8');
    const registered = [...register.matchAll(/from '\.\.\/([\w-]+)\//g)].map((match) => match[1]);
    expect(registered.length).toBeGreaterThan(0);
    expect(MOD_FEATURES.map((feature) => feature.id).sort()).toEqual(registered.sort());
  });
});

test("/message takes exactly the choices messages decide does, so the sidebar's buttons never type one the CLI refuses", () => {
  expect([...MOD_CHOICES]).toEqual([...MESSAGE_CHOICES]);
});

// A home on the new layout with one agreement job due and the runner lock as the mod writes it, so a tick answers it a run.
const tickedHome = (): string => {
  const home = mkdtempSync(join(tmpdir(), 'mods-contract-'));
  const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
  const lock = `${JSON.stringify({
    token: 'tok',
    session: 's-1',
    title: 'Ada · s-1',
    since: minutesAgo(5),
    beatAt: minutesAgo(0),
    every: 55,
    place: { cmux: { surfaceId: 'surface-1', workspaceId: 'workspace-1' } }
  })}\n`;
  const files: Record<string, string> = {
    [`${RUNTIME_DIR}/${HOME_MARKER_FILES[0]}`]: JSON.stringify({ plugin: pluginName() }),
    [`${RUNTIME_DIR}/ledger/layout.json`]: '{"layout":2}\n',
    [`${RUNTIME_DIR}/cache/roots.json`]: JSON.stringify({ at: Date.now(), plugins: [] }),
    [`${RUNTIME_DIR}/cache/heartbeat.json`]: JSON.stringify({ v: 1, tickedAt: minutesAgo(1), today: {}, jobs: { 'needs-you': [], on: [], off: [] }, running: [], waiting: [], next: [] }),
    [`${RUNTIME_DIR}/live/heartbeat/runner.json`]: lock,
    [`${RUNTIME_DIR}/ledger/jobs.json`]: JSON.stringify({
      day: { day: '', runs: 0, notifications: 0 },
      jobs: { 'ada-reviews': { state: 'idle', runsToday: 0, history: [], seenStatus: 'active' } },
      events: [],
      wokeAt: minutesAgo(1)
    }),
    'extensions/responsibilities/ada-reviews.md': [
      '---',
      'title: Ada’s reviews',
      'owns: Every review Ada asks for gets a first pass',
      'status: active',
      'schedule: every 2h',
      'review: 2099-01-10',
      'done-when: each request has a pass',
      'engage: silent',
      'tools: [Read]',
      '---',
      'Read each review request and leave a first pass.',
      ''
    ].join('\n')
  };
  Object.entries(files).forEach(([rel, content]) => {
    mkdirSync(dirname(join(home, rel)), { recursive: true });
    writeFileSync(join(home, rel), content);
  });
  return home;
};

test("the heartbeat mod reads the CLI's own tick answer and view, so a field renamed on either side fails here", async () => {
  const home = tickedHome();
  try {
    const proc = Bun.spawn([process.execPath, resolve(PLUGIN_SOURCE_ROOT, 'src', 'cli.ts'), 'heartbeat', 'tick'], {
      cwd: home,
      stdin: new TextEncoder().encode(JSON.stringify({ token: 'tok', agents: [] })),
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '', HOME: home, AGENT_HOME: home, TZ: 'UTC' }
    });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect(code, stderr).toBe(0);
    const cli: { runs: Record<string, unknown>[] } = JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null');
    const read: unknown = parseAnswer(stdout);
    expect(parseAnswer(stdout)?.runs.length, 'the due job is answered as a run').toBe(1);
    // The mod reads every field of every run but the two only the CLI uses.
    const unread = ({ trigger: _trigger, startedAt: _startedAt, ...run }: Record<string, unknown>) => run;
    expect(read, 'every field of every run the mod reads, its policy whole').toEqual({ ...cli, runs: cli.runs.map(unread) });
    const viewPath = join(home, RUNTIME_DIR, 'cache', 'heartbeat.json');
    expect(existsSync(viewPath)).toBe(true);
    const view = JSON.parse(readFileSync(viewPath, 'utf-8'));
    expect(parseView(readFileSync(viewPath, 'utf-8'))).toEqual({
      tickedAt: view.tickedAt,
      revision: view.revision,
      runner: { beatAt: view.runner.beatAt, live: view.runner.live },
      running: view.running.map(({ job, startedAt }: { job: string; startedAt: string }) => ({ job, startedAt })),
      waiting: view.waiting,
      next: view.next,
      needsYou: view.jobs['needs-you'].length
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 60_000);

test("the heartbeat mod reads a run of every kind the CLI's job kinds name", () => {
  expect([...RUN_KINDS].toSorted()).toEqual(Object.values(KINDS).map((row) => row.kind).toSorted());
});

test('/heartbeat reads intervals as minutes, within 5 minutes and a day', () => {
  const samples = ['15m', '15 mins', '1h', '2 hours', '90 minutes', '2m', '25h', 'soon'];
  expect(samples.map(parseEvery).map((minutes) => (typeof minutes === 'number' ? minutes : 'refused'))).toEqual([
    15, 15, 60, 120, 90, 'refused', 'refused', 'refused'
  ]);
});

test('the guard knows every grant a home can give, and nothing more', () => {
  expect([COMMIT_GRANT, ...GRANTED_TOOLS].toSorted()).toEqual(Object.values(GRANT).toSorted());
});

test("the runner's closing-line check reads an answer as the job's own outcome reader does", () => {
  const answers = [
    'Drafted it.\nchanged: review drafted on #214',
    '**quiet: nothing owed**',
    'needs-you: approve the draft',
    'error: the sweep failed',
    'Done.\n\nwaiting: CI on #214\n',
    'Waiting on the lane agents.',
    'changed:',
    ''
  ];
  expect(answers.map(endsOnOutcome)).toEqual(
    answers.map((answer) => !readOutcome(answer).text.startsWith('no outcome line'))
  );
  expect(answers.map(endsOnOutcome), 'both ways, not all one').toEqual([
    true,
    true,
    true,
    true,
    true,
    false,
    false,
    false
  ]);
});
