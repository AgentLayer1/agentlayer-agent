import { afterAll, describe, expect, mock, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { HOME_MARKER_FILES, PLUGIN_SOURCE_ROOT, RUNTIME_DIR, pluginName } from '@/shared/naming';
import { updateNotes } from '@/notes/ledger';
import { HEALTH, healthOf, TICK_MAX_MS, TICK_STALE_MS } from '../../mods/heartbeat/contract';
import { readView, type HeartbeatView } from './view';

const base = mkdtempSync(join(tmpdir(), 'heartbeat-tick-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const CLI = resolve(PLUGIN_SOURCE_ROOT, 'src', 'cli.ts');
const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

const JOB = [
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
].join('\n');

const write = (home: string, rel: string, content: string): void => {
  mkdirSync(dirname(join(home, rel)), { recursive: true });
  writeFileSync(join(home, rel), content);
};

// An upgraded home that ticked a minute ago, with the weekly card switched on and last posted an hour ago.
const homeOf = (): string => {
  const home = mkdtempSync(join(base, 'home-'));
  write(home, `${RUNTIME_DIR}/${HOME_MARKER_FILES[0]}`, JSON.stringify({ plugin: pluginName() }));
  write(home, `${RUNTIME_DIR}/ledger/layout.json`, '{"layout":2}\n');
  write(home, `${RUNTIME_DIR}/cache/roots.json`, JSON.stringify({ at: Date.now(), plugins: [] }));
  write(
    home,
    `${RUNTIME_DIR}/cache/heartbeat.json`,
    JSON.stringify({ v: 1, tickedAt: minutesAgo(1), today: {}, jobs: { 'needs-you': [], on: [], off: [] }, running: [], waiting: [], next: [] })
  );
  write(home, 'extensions/responsibilities/weekly-goals.md', '---\nstatus: active\nschedule: "*/15 * * * *"\n---\n');
  write(home, 'extensions/responsibilities/ada-reviews.md', JOB);
  write(
    home,
    `${RUNTIME_DIR}/ledger/jobs.json`,
    JSON.stringify({
      day: { day: '', runs: 0, notifications: 0 },
      jobs: {
        'weekly-goals': { state: 'idle', runsToday: 0, history: [], lastRunAt: minutesAgo(60), seenStatus: 'active' },
        'ada-reviews': { state: 'idle', runsToday: 0, history: [], seenStatus: 'active' }
      },
      events: [],
      wokeAt: minutesAgo(1)
    })
  );
  return home;
};

const cliIn = async (
  home: string,
  args: readonly string[],
  stdin = '',
  env: Readonly<Record<string, string>> = {}
): Promise<{ code: number; stdout: string; stderr: string }> => {
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    cwd: home,
    stdin: new TextEncoder().encode(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '', HOME: home, AGENT_HOME: home, TZ: 'UTC', GIT_ALLOW_PROTOCOL: 'file', ...env }
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ]);
  return { code, stdout: stdout.trim(), stderr };
};

const tickIn = async (
  home: string,
  stdin = '',
  env: Readonly<Record<string, string>> = {}
): Promise<{ code: number; answer: unknown; stderr: string }> => {
  const { code, stdout, stderr } = await cliIn(home, ['heartbeat', 'tick'], stdin, env);
  return { code, answer: stdout ? JSON.parse(stdout.split('\n').at(-1) ?? 'null') : null, stderr };
};

// Each call `fn` gets, noted with whether the book's lock was held at that moment, then passed through unchanged.
const noting =
  <A extends unknown[], R>(calls: string[], name: string, lock: string, fn: (...args: A) => R) =>
  (...args: A): R => {
    calls.push(`${name}: ${existsSync(lock) ? 'locked' : 'free'}`);
    return fn(...args);
  };

const json = (home: string, rel: string): unknown => JSON.parse(readFileSync(join(home, rel), 'utf-8'));

interface Answered {
  runner: boolean;
  runs: {
    id: string;
    job: string;
    prompt?: string;
    agent: { type: string; register?: { name: string } };
    policy: { proposesAs?: string };
  }[];
}

const isAnswered = (value: unknown): value is Answered =>
  typeof value === 'object' && value !== null && 'runs' in value && Array.isArray(value.runs);

describe('heartbeat tick, from a plain shell', () => {
  test("a wake asks about a pilot whose trial is over, and the sidebar shows the card at once", async () => {
    const home = homeOf();
    write(home, 'extensions/responsibilities/ada-reviews.md', JOB.replace('status: active', 'status: pilot').replace('review: 2099-01-10\n', ''));
    const history = [{ at: minutesAgo(60), outcome: 'quiet', line: 'nothing owed' }];
    const trial = { state: 'idle', runsToday: 0, history, seenStatus: 'pilot', lastRunAt: minutesAgo(1), pilotSince: minutesAgo(15 * 24 * 60) };
    write(home, `${RUNTIME_DIR}/ledger/jobs.json`, JSON.stringify({ day: { day: '', runs: 0, notifications: 0 }, jobs: { 'ada-reviews': trial } }));
    await cliIn(home, ['heartbeat', 'emit', 'wake']);
    await tickIn(home);
    expect(readFileSync(join(home, `${RUNTIME_DIR}/cache/sidebar/data.json`), 'utf-8')).toContain('Keep, change or drop');
  }, 60_000);

  test('with no runner, a due card is posted, model work waits, and the view is written', async () => {
    const home = homeOf();
    const { code, answer, stderr } = await tickIn(home);
    expect(code, stderr).toBe(0);
    expect(answer).toMatchObject({ runner: false, runs: [] });
    const deck = JSON.stringify(json(home, `${RUNTIME_DIR}/ledger/proposals.json`));
    expect(deck).toContain("Set this week's goals");
    expect(deck, 'a check job runs with no runner too: this home has never had a full sync').toContain('Run a full sync');
    const view = json(home, `${RUNTIME_DIR}/cache/heartbeat.json`);
    expect(view).toMatchObject({ v: 1, runner: null, waiting: ['ada-reviews'] });
    expect(readFileSync(join(home, `${RUNTIME_DIR}/cache/heartbeat.js`), 'utf-8')).toStartWith(
      'window.agentlayerHeartbeat = {'
    );
  }, 60_000);

  test("a deck that won't take a card costs that card alone: the tick still answers and writes its view", async () => {
    const home = homeOf();
    write(home, `${RUNTIME_DIR}/ledger/proposals.json`, '{ not json');
    const { code, answer, stderr } = await tickIn(home);
    expect(code, stderr).toBe(0);
    expect(answer).toMatchObject({ runner: false });
    expect(json(home, `${RUNTIME_DIR}/cache/heartbeat.json`)).toMatchObject({ v: 1 });
  }, 60_000);

  test("with the live runner's Seen, a due job is answered as a run to spawn; its end next tick is recorded and reported", async () => {
    const home = homeOf();
    write(
      home,
      `${RUNTIME_DIR}/live/heartbeat/runner.json`,
      JSON.stringify({
        token: 'tok',
        session: 's-1',
        title: 'Ada · main',
        since: minutesAgo(5),
        beatAt: minutesAgo(0),
        every: 55
      })
    );
    const first = await tickIn(home, JSON.stringify({ token: 'tok', agents: [] }));
    expect(first.code, first.stderr).toBe(0);
    const answered = isAnswered(first.answer) ? first.answer : { runner: false, runs: [] };
    expect(answered.runner).toBe(true);
    const run = answered.runs.find((item) => item.job === 'ada-reviews');
    expect(run?.agent).toMatchObject({
      type: `${pluginName()}:resp-ada-reviews`,
      register: { name: 'resp-ada-reviews' }
    });
    expect(run?.prompt).toContain('Read each review request');
    expect(run?.policy.proposesAs).toBe('ada-reviews');
    const napped = await tickIn(home, JSON.stringify({ token: 'tok', agents: [], slept: true }));
    const held = isAnswered(napped.answer) ? napped.answer.runs.find((item) => item.job === 'ada-reviews') : undefined;
    expect([held?.id, held?.prompt], 'still its run, with nothing to start it on while settling').toEqual([run?.id, undefined]);
    const seen = {
      token: 'tok',
      agents: ['agent-1'],
      attached: [{ runId: run?.id ?? '', agentId: 'agent-1' }],
      ended: [{ agentId: 'agent-1', reason: 'answer', answer: 'Looked at two.\nchanged: 2 first passes left' }]
    };
    const second = await tickIn(home, JSON.stringify(seen));
    expect(second.code, second.stderr).toBe(0);
    expect(second.answer).toMatchObject({ runner: true, runs: [] });
    const book = json(home, `${RUNTIME_DIR}/ledger/jobs.json`);
    const record = typeof book === 'object' && book !== null && 'jobs' in book ? JSON.stringify(book.jobs) : '';
    expect(record).toContain('"line":"2 first passes left"');
    const report = /"report":"([^"]+)"/.exec(record)?.[1] ?? '';
    expect(report).toStartWith('responsibilities/');
    expect(existsSync(join(home, 'reports', report))).toBe(true);
  }, 60_000);

  test("an on: run's brief quotes its event inside the fence; a clock's has none; the policy is the same either way", async () => {
    const runnerSeen = JSON.stringify({ token: 'tok', agents: [] });
    const runOn = async (event: object | null): Promise<{ prompt: string; policy: string }> => {
      const home = homeOf();
      write(home, 'extensions/responsibilities/ada-reviews.md', JOB.replace('tools: [Read]', 'tools: [Read]\non: [github.pull_request.*]'));
      write(
        home,
        `${RUNTIME_DIR}/live/heartbeat/runner.json`,
        JSON.stringify({ token: 'tok', session: 's-1', title: 'Ada · main', since: minutesAgo(5), beatAt: minutesAgo(0), every: 55 })
      );
      if (event) {
        write(home, `${RUNTIME_DIR}/inbox/gh-1.json`, JSON.stringify(event));
      }
      const { code, answer, stderr } = await tickIn(home, runnerSeen);
      expect(code, stderr).toBe(0);
      const run = (isAnswered(answer) ? answer.runs : []).find((item) => item.job === 'ada-reviews');
      return { prompt: run?.prompt ?? '', policy: JSON.stringify(run?.policy ?? null).replaceAll(home, '<home>') };
    };
    const [onEvent, onClock] = await Promise.all([
      runOn({
        v: 1,
        id: 'gh-1',
        kind: 'github.pull_request.review_requested',
        source: 'github-webhook',
        at: minutesAgo(1),
        data: { repo: 'acme/web', number: 412 }
      }),
      runOn(null)
    ]);
    const fenced = /<untrusted-source label="[^"]*">\n([\s\S]*?)\n<\/untrusted-source>/.exec(onEvent.prompt)?.[1];
    expect(fenced).toContain('"repo": "acme/web"');
    expect(fenced).toContain('"number": 412');
    expect(onClock.prompt).toContain('Read each review request');
    expect(onClock.prompt).not.toContain('untrusted-source');
    expect(onEvent.policy).toContain('"proposesAs":"ada-reviews"');
    expect(onEvent.policy).toBe(onClock.policy);
  }, 60_000);

  test("posts a card only once the book's lease is released, so the deck's lease never waits inside it", async () => {
    const home = homeOf();
    const deckLock = join(home, `${RUNTIME_DIR}/ledger/proposals.json.lock`);
    const bookLock = join(home, `${RUNTIME_DIR}/ledger/jobs.json.lock`);
    writeFileSync(deckLock, 'held by another writer');
    const ticking = tickIn(home);
    const started = Date.now();
    const sample = async (seen: readonly boolean[]): Promise<readonly boolean[]> => {
      if (Date.now() - started >= 1_500) {
        return seen;
      }
      await Bun.sleep(20);
      return sample([...seen, existsSync(bookLock)]);
    };
    const samples = await sample([]);
    rmSync(deckLock);
    const { code, stderr } = await ticking;
    expect(code, stderr).toBe(0);
    expect(samples.filter(Boolean).length, 'the book stayed locked while the deck was held').toBeLessThan(10);
    expect(JSON.stringify(json(home, `${RUNTIME_DIR}/ledger/proposals.json`))).toContain("Set this week's goals");
    const book = JSON.stringify(json(home, `${RUNTIME_DIR}/ledger/jobs.json`));
    expect(book).toContain('"weekly-goals"');
    expect(book).toContain('Proposed');
  }, 60_000);

  test("reads the inbox before the book's lock, and judges the runner as it stands under that lock", async () => {
    const home = homeOf();
    const runnerFile = join(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`);
    const lockOf = (token: string): string =>
      JSON.stringify({ token, session: 's-1', title: 'Ada · main', since: minutesAgo(5), beatAt: minutesAgo(0), every: 55 });
    write(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`, lockOf('tok'));
    write(home, `${RUNTIME_DIR}/inbox/bad.json`, '{');
    // Holds the book's lock until the tick has read the inbox, then hands the runner to another tab and lets go.
    const holder = Bun.spawn(
      [
        process.execPath,
        '-e',
        [
          "import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';",
          `const lock = ${JSON.stringify(join(home, `${RUNTIME_DIR}/ledger/jobs.json.lock`))};`,
          'writeFileSync(lock, `${process.pid} holder`);',
          "console.log('held');",
          `const until = Date.now() + 10_000;`,
          `const rejected = ${JSON.stringify(join(home, `${RUNTIME_DIR}/inbox/rejected`))};`,
          `while (!(existsSync(rejected) && readdirSync(rejected).some((name) => name.endsWith('.json'))) && Date.now() < until) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); }`,
          `writeFileSync(${JSON.stringify(runnerFile)}, ${JSON.stringify(lockOf('another-tab'))});`,
          'rmSync(lock);'
        ].join('\n')
      ],
      { stdout: 'pipe', stderr: 'pipe' }
    );
    const reader = holder.stdout.getReader();
    await reader.read();
    const { code, answer, stderr } = await tickIn(home, JSON.stringify({ token: 'tok', agents: [] }));
    expect(await holder.exited).toBe(0);
    expect(code, stderr).toBe(0);
    expect(answer).toMatchObject({ runner: false, runs: [] });
  }, 60_000);

  test('the tick that pauses an overdue job publishes it under off', async () => {
    const home = homeOf();
    write(home, 'extensions/responsibilities/ada-reviews.md', JOB.replace('review: 2099-01-10', 'review: 2026-01-10'));
    const { code, stderr } = await tickIn(home);
    expect(code, stderr).toBe(0);
    expect(readFileSync(join(home, 'extensions/responsibilities/ada-reviews.md'), 'utf-8')).toContain('status: paused');
    const view = readView(join(home, `${RUNTIME_DIR}/cache/heartbeat.json`));
    expect(view?.jobs.off.map(({ name }) => name)).toContain('ada-reviews');
  }, 60_000);

  test("the view leaves out a shipped job left off while a home copy on duty replaces it", async () => {
    const home = homeOf();
    const wrap = readFileSync(resolve(PLUGIN_SOURCE_ROOT, 'responsibilities/evening-wrap.md'), 'utf8');
    write(home, 'extensions/responsibilities/acme-wrap.md', wrap.replace('status: proposed', 'status: pilot\nreplaces: evening-wrap'));
    const view = await inHome(home, async () => (await import('./tick')).viewNow(new Date()));
    const listed = Object.values(view.jobs).flatMap((jobs) => jobs.map(({ name }) => name));
    expect(listed).toContain('acme-wrap');
    expect(listed).not.toContain('evening-wrap');
  }, 60_000);

  test('after the runner tab lets its lock go, the status verb, the dashboard and the saved view judge health alike', async () => {
    const home = homeOf();
    write(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`, runnerLock(minutesAgo(0)));
    const first = await tickIn(home, JSON.stringify({ token: 'tok', agents: [] }));
    expect(first.code, first.stderr).toBe(0);
    rmSync(join(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`));
    const saved = readView(join(home, `${RUNTIME_DIR}/cache/heartbeat.json`));
    const status = await cliIn(home, ['heartbeat', 'status', '--json']);
    expect(status.code, status.stderr).toBe(0);
    const built = await inHome(home, async () => (await import('./tick')).viewNow(new Date()));
    const now = new Date();
    expect([healthOf(saved, now), healthOf(JSON.parse(status.stdout), now), healthOf(built, now)]).toEqual([HEALTH.live, HEALTH.live, HEALTH.live]);
    const cron = await tickIn(home);
    expect(cron.code, cron.stderr).toBe(0);
    const after = await cliIn(home, ['heartbeat', 'status', '--json']);
    expect([healthOf(readView(join(home, `${RUNTIME_DIR}/cache/heartbeat.json`)), now), healthOf(JSON.parse(after.stdout), now)]).toEqual([
      HEALTH.noRunner,
      HEALTH.noRunner
    ]);
  }, 60_000);

  test('ticking for checks alone, a due card posts and the view says which jobs need Claude; off says so until the next tick', async () => {
    const home = homeOf();
    const health = async () => {
      const { stdout } = await cliIn(home, ['heartbeat', 'status', '--json']);
      return healthOf(JSON.parse(stdout), new Date());
    };
    const { code, stderr } = await cliIn(home, ['heartbeat', 'tick', '--checks']);
    expect(code, stderr).toBe(0);
    expect(await health()).toBe(HEALTH.checks);
    const view = readView(join(home, `${RUNTIME_DIR}/cache/heartbeat.json`));
    const jobs = view?.jobs.on ?? [];
    expect(jobs.find(({ name }) => name === 'ada-reviews')).toMatchObject({ line: 'needs AI' });
    expect(view?.next.map(({ job }) => job)).not.toContain('ada-reviews');
    expect(view?.waiting).toEqual([]);
    expect(readFileSync(join(home, `${RUNTIME_DIR}/ledger/proposals.json`), 'utf-8')).toContain('weekly-goals');

    expect((await cliIn(home, ['heartbeat', 'off'])).code).toBe(0);
    expect(await health()).toBe(HEALTH.off);
    expect((await cliIn(home, ['heartbeat', 'tick', '--checks'])).code).toBe(0);
    expect(await health()).toBe(HEALTH.checks);

    write(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`, runnerLock(minutesAgo(0)));
    const held = await cliIn(home, ['heartbeat', 'off']);
    expect(held.code).toBe(1);
    expect(held.stderr).toContain('holds the heartbeat; turn it off there');
  }, 60_000);

  test('just after a wake, checks alone hold model work in case a runner returns, and no screen says it will start', async () => {
    const home = homeOf();
    const view = join(home, `${RUNTIME_DIR}/cache/heartbeat.json`);
    writeFileSync(view, JSON.stringify(Object.assign({}, json(home, `${RUNTIME_DIR}/cache/heartbeat.json`), { tickedAt: minutesAgo(600) })));
    const ran = { state: 'idle', runsToday: 0, history: [], lastRunAt: minutesAgo(600), seenStatus: 'active' };
    write(home, `${RUNTIME_DIR}/ledger/jobs.json`, JSON.stringify({ day: { day: '', runs: 0, notifications: 0 }, jobs: { 'ada-reviews': ran } }));
    expect((await cliIn(home, ['heartbeat', 'tick', '--checks'])).code).toBe(0);
    expect(json(home, `${RUNTIME_DIR}/live/heartbeat/runs.json`)).toMatchObject({ jobs: { 'ada-reviews': { pending: { trigger: 'schedule' } } } });
    expect(readView(view)?.waiting).toEqual([]);
  }, 60_000);

  test("reads the tasks summary and the scout's notes and public brief before the book's lock, never inside it", async () => {
    const home = homeOf();
    write(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`, runnerLock(minutesAgo(0)));
    write(home, 'extensions/responsibilities/scout.md', '---\nstatus: active\n---\n');
    write(home, 'knowledge/public.md', PUBLIC);
    write(home, `${RUNTIME_DIR}/inbox/wake-1.json`, JSON.stringify({ v: 1, id: 'wake-1', kind: 'wake', source: 'test', at: minutesAgo(0) }));
    write(home, `${RUNTIME_DIR}/inbox/scout-1.json`, JSON.stringify({ v: 1, id: 'scout-1', kind: 'scout', source: 'test', at: minutesAgo(0) }));
    const lock = join(home, `${RUNTIME_DIR}/ledger/jobs.json.lock`);
    const tasks = { ...(await import('@/responsibilities/tasks')) };
    const notes = { ...(await import('@/notes/command')) };
    const calls: string[] = [];
    mock.module('@/responsibilities/tasks', () => ({
      ...tasks,
      summaryWrittenAt: noting(calls, 'summaryWrittenAt', lock, tasks.summaryWrittenAt),
      tasksSection: noting(calls, 'tasksSection', lock, tasks.tasksSection)
    }));
    mock.module('@/notes/command', () => ({ ...notes, nextBrief: noting(calls, 'nextBrief', lock, notes.nextBrief) }));
    try {
      const answer = await inHome(home, async () => {
        const saved = process.env.AGENT_NOTES_SCOUT;
        process.env.AGENT_NOTES_SCOUT = 'true';
        try {
          const { tick } = await import('./tick');
          return await tick({ token: 'tok', agents: [] }, { alerts: [], redraw: () => undefined });
        } finally {
          process.env.AGENT_NOTES_SCOUT = saved;
        }
      });
      expect(answer.runs.map((run) => run.job).toSorted()).toEqual(['ada-reviews', 'scout', 'tasks']);
      expect(calls.filter((call) => call.startsWith('tasksSection') || call.startsWith('nextBrief')), 'both were read').toHaveLength(2);
      expect(calls.filter((call) => call.endsWith('locked'))).toEqual([]);
    } finally {
      mock.module('@/responsibilities/tasks', () => tasks);
      mock.module('@/notes/command', () => notes);
    }
  }, 60_000);

  test("a pending slot or run in the wrong shape in the live book is dropped, and the tick goes on", async () => {
    const home = homeOf();
    const policy = { tools: [], shell: 'none', commands: {}, writes: [], answersDialogs: false };
    const run = { id: 'r-1', job: 'weekly-goals', kind: 'card', trigger: 'schedule', startedAt: minutesAgo(1), deadlineAt: minutesAgo(-4), runner: '', agent: { type: '' }, policy };
    write(
      home,
      `${RUNTIME_DIR}/live/heartbeat/runs.json`,
      JSON.stringify({ jobs: { 'ada-reviews': { pending: { at: minutesAgo(1), trigger: 'review.request', events: {} } }, 'weekly-goals': { run } }, events: [] })
    );
    const { code, stderr } = await tickIn(home);
    expect(code, stderr).toBe(0);
    expect(stderr).toContain("ada-reviews: its live pending didn't read, so it was dropped");
  }, 60_000);

  test('refuses a Seen with no agents array, which would end every attached run', async () => {
    const home = homeOf();
    const { code, stderr } = await tickIn(home, JSON.stringify({ token: 'tok' }));
    expect(code).toBe(1);
    expect(stderr).toContain('is not a Seen');
  }, 60_000);

  test('refuses a home still on the old layout', async () => {
    const home = homeOf();
    rmSync(join(home, `${RUNTIME_DIR}/ledger/layout.json`));
    const { code, stderr } = await tickIn(home);
    expect(code).toBe(1);
    expect(stderr).toContain(`This home's state is on the old layout; run /${pluginName()}:upgrade first.`);
  }, 60_000);
});

const inHome = async <T>(home: string, work: () => Promise<T>): Promise<T> => {
  const saved = process.env.AGENT_HOME;
  process.env.AGENT_HOME = home;
  try {
    return await work();
  } finally {
    process.env.AGENT_HOME = saved;
  }
};

const runnerLock = (beatAt: string): string =>
  JSON.stringify({ token: 'tok', session: 's-1', title: 'Ada · main', since: beatAt, beatAt, every: 55 });

const PUBLIC = ['---', 'title: Public', '---', '## Names', '- Acme Widgets', ''].join('\n');

interface Built {
  job: string;
  agent: { type: string; register?: { name: string; prompt: string; tools: readonly string[] } };
  policy: { privateNames?: readonly string[] };
}

// A home whose brain and scout are both due at the live runner's next tick: a capture to compile, a wake and notes on.
const scoutingHome = (publicFacts: boolean): string => {
  const home = homeOf();
  write(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`, runnerLock(minutesAgo(0)));
  write(home, 'extensions/responsibilities/scout.md', '---\nstatus: active\n---\n');
  write(home, 'knowledge/raw/inbox/a-capture.md', '# A capture\n\nSomething to keep.\n');
  write(home, `${RUNTIME_DIR}/inbox/wake-1.json`, JSON.stringify({ v: 1, id: 'wake-1', kind: 'wake', source: 'test', at: minutesAgo(0) }));
  if (publicFacts) {
    write(home, 'knowledge/public.md', PUBLIC);
  }
  return home;
};

const builtRuns = async (home: string, folders: readonly string[]): Promise<Built[]> =>
  inHome(home, async () => {
    const saved = process.env.AGENT_NOTES_SCOUT;
    process.env.AGENT_NOTES_SCOUT = 'true';
    try {
      updateNotes(() => ({ next: { notes: [], ranAt: { brain: minutesAgo(60), waiting: minutesAgo(60) } }, result: undefined }));
      const { tick } = await import('./tick');
      const answer = await tick({ token: 'tok', agents: [], folders }, { alerts: [], redraw: () => undefined });
      return answer.runs.map((run) => ({ job: run.job, agent: run.agent, policy: run.policy }));
    } finally {
      process.env.AGENT_NOTES_SCOUT = saved;
    }
  });

describe('whether the operator is around', () => {
  test("the runner's tab counts by the operator's prompts there, never by its own beat", async () => {
    const { lastUseOf } = await import('./tick');
    const { FILES } = await import('@/config');
    const { writeLive } = await import('@/live/live');
    const saved = process.env.AGENT_HOME;
    process.env.AGENT_HOME = mkdtempSync(join(base, 'around-'));
    try {
      const now = new Date('2026-12-12T10:00:00Z');
      writeLive('claude', 'runner-1', 'idle', now);
      expect(lastUseOf(now, 'runner-1'), 'working only in the home, with no prompt yet').toBeNull();
      writeLive('claude', 'other-1', 'idle', new Date('2026-12-12T09:00:00Z'));
      expect(lastUseOf(now, 'runner-1'), 'another session’s beat').toBe('2026-12-12T09:00:00.000Z');
      mkdirSync(dirname(FILES.RUNNER_PROMPT), { recursive: true });
      writeFileSync(FILES.RUNNER_PROMPT, JSON.stringify({ at: '2026-12-12T09:58:00.000Z' }));
      expect(lastUseOf(now, 'runner-1'), 'a prompt in the runner’s tab, newer than any beat').toBe('2026-12-12T09:58:00.000Z');
      writeFileSync(FILES.RUNNER_PROMPT, 'not json');
      expect(lastUseOf(now, 'runner-1'), 'an unreadable record counts for nothing').toBe('2026-12-12T09:00:00.000Z');
    } finally {
      process.env.AGENT_HOME = saved;
    }
  });
});

describe('heartbeat tick, in process', () => {
  test('every built-in run carries its whole agent, so any runner can register it', async () => {
    const web = await builtRuns(scoutingHome(true), []);
    const home = await builtRuns(scoutingHome(false), []);
    const agents = [...web, ...home].map((run) => [run.agent.type.split(':').at(-1), run.agent.register?.name, Boolean(run.agent.register?.prompt), run.agent.register?.tools.length ? 'tools' : 'none']);
    expect(agents.toSorted()).toEqual(
      [
        ['brain-refresh', 'brain-refresh', true, 'tools'],
        ['brain-refresh', 'brain-refresh', true, 'tools'],
        ['home-lens', 'home-lens', true, 'tools'],
        ['scout', 'scout', true, 'tools']
      ].toSorted()
    );
  }, 60_000);

  test("the web scout's private names hold every folder the runner's session can see, not only the home's settings'", async () => {
    const [scout] = (await builtRuns(scoutingHome(true), ['/Users/ada/Clients/Initech-billing'])).filter((run) => run.job === 'scout');
    expect(scout?.policy.privateNames).toContain('initechbilling');
  }, 60_000);

  test("a job that searches carries the private names, less the agent's own and what the operator made public", async () => {
    const namesFor = async (tools: string): Promise<{ home: string; names?: readonly string[] }> => {
      const home = homeOf();
      write(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`, runnerLock(minutesAgo(0)));
      write(home, 'extensions/responsibilities/ada-reviews.md', JOB.replace('tools: [Read]', `tools: [${tools}]`));
      write(home, 'knowledge/public.md', PUBLIC);
      const runs = await builtRuns(home, ['/Users/ada/Clients/Initech-billing', '/Users/ada/Clients/acme-widgets']);
      const run = runs.find((item) => item.job === 'ada-reviews');
      expect(run, tools).toBeDefined();
      return { home, names: run?.policy.privateNames };
    };
    const { home, names } = await namesFor('web_search, Read');
    expect(names).toContain('initechbilling');
    expect(names, 'public').not.toContain('acmewidgets');
    expect(names, 'its own').not.toContain(basename(home).toLowerCase().replace(/[^a-z0-9]/g, ''));
    expect((await namesFor('task_query, Read')).names, 'nothing it does reaches the web').toBeUndefined();
  }, 60_000);

  test("two new cards on the day's last notification send one, and a job that needs you still says so, uncounted", async () => {
    const home = homeOf();
    write(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`, runnerLock(new Date().toISOString()));
    const heard: string[] = [];
    const deps = {
      alerts: [{ name: 'test', available: () => true, deliver: (title: string, body: string) => void heard.push(`${title}: ${body}`) }],
      redraw: () => undefined
    };
    const notifications = await inHome(home, async () => {
      const [{ tick }, { readBook, updateBook, dayOf }, { todayDate }] = await Promise.all([
        import('./tick'),
        import('@/responsibilities/ledger'),
        import('@/shared/date')
      ]);
      const day = todayDate();
      updateBook((current) => ({ next: { ...current, day: { day, runs: 0, notifications: 9 } }, result: undefined }));
      const { runs } = await tick({ token: 'tok', agents: [] }, deps);
      const deck = readFileSync(join(home, `${RUNTIME_DIR}/ledger/proposals.json`), 'utf-8');
      expect(["Set this week's goals", 'Run a full sync'].every((title) => deck.includes(title)), 'both cards joined').toBe(true);
      expect(heard).toHaveLength(1);
      const runId = runs.find((run) => run.job === 'ada-reviews')?.id ?? '';
      const ended = [{ agentId: 'agent-1', reason: 'answer', answer: 'needs-you: which branch?' }];
      await tick({ token: 'tok', agents: ['agent-1'], attached: [{ runId, agentId: 'agent-1' }], ended }, deps);
      return dayOf(readBook(), day).notifications;
    });
    expect(heard.slice(1)).toEqual([expect.stringContaining('which branch?')]);
    expect(notifications).toBe(10);
  }, 60_000);

  test("an idle runner's heartbeat reads live all the way to its next tick five minutes on", async () => {
    const home = mkdtempSync(join(base, 'idle-'));
    write(home, `${RUNTIME_DIR}/${HOME_MARKER_FILES[0]}`, JSON.stringify({ plugin: pluginName() }));
    write(home, `${RUNTIME_DIR}/ledger/layout.json`, '{"layout":2}\n');
    write(home, `${RUNTIME_DIR}/cache/roots.json`, JSON.stringify({ at: Date.now(), plugins: [] }));
    const now = new Date();
    write(home, `${RUNTIME_DIR}/live/heartbeat/runner.json`, runnerLock(now.toISOString()));
    const view = await inHome(home, async () => {
      const { tick } = await import('./tick');
      await tick(undefined, { alerts: [], redraw: () => undefined }, now);
      return readView();
    });
    const later = (ms: number): Date => new Date(now.getTime() + ms);
    expect([later(4 * 60_000), later(TICK_MAX_MS)].map((at) => healthOf(view, at)), 'between ticks').toEqual([HEALTH.live, HEALTH.live]);
    expect(healthOf(view, later(TICK_STALE_MS + 1)), 'no tick for seven minutes').toBe(HEALTH.stopped);
  }, 60_000);

  test('a change of health redraws the surfaces, and a tick that changes nothing does not', async () => {
    const home = mkdtempSync(join(base, 'quiet-'));
    write(home, `${RUNTIME_DIR}/${HOME_MARKER_FILES[0]}`, JSON.stringify({ plugin: pluginName() }));
    write(home, `${RUNTIME_DIR}/ledger/layout.json`, '{"layout":2}\n');
    write(home, `${RUNTIME_DIR}/cache/roots.json`, JSON.stringify({ at: Date.now(), plugins: [] }));
    write(home, `${RUNTIME_DIR}/cache/heartbeat.json`, JSON.stringify({ v: 1, tickedAt: minutesAgo(10), runner: null, today: {}, jobs: { 'needs-you': [], on: [], off: [] }, running: [], waiting: [], next: [] }));
    const saved = process.env.AGENT_HOME;
    process.env.AGENT_HOME = home;
    try {
      const { tick } = await import('./tick');
      const drawn: string[] = [];
      const deps = { alerts: [], redraw: (at: string) => void drawn.push(at) };
      await tick(undefined, deps);
      expect(drawn, 'stopped to no runner').toHaveLength(1);
      await tick(undefined, deps);
      expect(drawn, 'no runner again, the book as it was').toHaveLength(1);
      const lock = (session: string) =>
        write(
          home,
          `${RUNTIME_DIR}/live/heartbeat/runner.json`,
          JSON.stringify({ token: `${session}@t`, session, title: `Acme · ${session}`, since: minutesAgo(1), beatAt: minutesAgo(0), every: 55 })
        );
      lock('first');
      await tick(undefined, deps);
      expect(drawn, 'a runner took the lock').toHaveLength(2);
      lock('second');
      await tick(undefined, deps);
      expect(drawn, 'another tab took over a live home: same health, a new place').toHaveLength(3);
    } finally {
      process.env.AGENT_HOME = saved;
    }
  }, 60_000);
});

describe('healthOf', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString();
  const viewAt = (tickedAt: string, live: boolean | null): HeartbeatView => ({
    v: 1,
    tickedAt,
    revision: 0,
    runner: live === null ? null : { title: 'Ada · main', session: 's', beatAt: tickedAt, live },
    running: [],
    waiting: [],
    next: [],
    today: { runs: 0, cap: 40, notes: { sent: 0, cap: 3 }, refreshedAt: '' },
    jobs: { 'needs-you': [], on: [], off: [] },
    recent: [],
    inbox: { waiting: 0, rejected: 0 }
  });

  test('off with no view, stopped once the last tick is seven minutes old, no runner unless the tick found one live, live otherwise', () => {
    expect(healthOf(null, now)).toBe(HEALTH.off);
    expect(healthOf(viewAt('', null), now), 'a view built before any tick').toBe(HEALTH.off);
    expect(healthOf(viewAt('2026-12-11T11:52:00Z', true), now)).toBe(HEALTH.stopped);
    expect(healthOf(viewAt('2026-12-11T11:59:00Z', null), now)).toBe(HEALTH.noRunner);
    expect(healthOf(viewAt('2026-12-11T11:59:00Z', false), now)).toBe(HEALTH.noRunner);
    expect(healthOf(viewAt('2026-12-11T11:59:00Z', true), now)).toBe(HEALTH.live);
  });

  test('with no runner on purpose it reads checks, still stops, and gives way to a live runner', () => {
    expect(healthOf({ ...viewAt('2026-12-11T11:59:00Z', null), checks: true }, now)).toBe(HEALTH.checks);
    expect(healthOf({ ...viewAt('2026-12-11T11:52:00Z', null), checks: true }, now)).toBe(HEALTH.stopped);
    expect(healthOf({ ...viewAt('2026-12-11T11:59:00Z', true), checks: true }, now)).toBe(HEALTH.live);
  });

  test("its own threshold is TICK_STALE_MS for the last tick", () => {
    expect(healthOf(viewAt(ago(TICK_STALE_MS), true), now)).toBe(HEALTH.live);
    expect(healthOf(viewAt(ago(TICK_STALE_MS + 1), true), now)).toBe(HEALTH.stopped);
  });

  test("a runner turned off reads off, not stopped, until a later tick's view, which carries no off, says otherwise", () => {
    const off = '2026-12-11T11:00:00Z';
    const released = { ...viewAt(off, null), offAt: off };
    expect(healthOf(released, new Date('2026-12-11T11:00:30Z')), 'at once').toBe(HEALTH.off);
    expect(healthOf(released, now), 'an hour on').toBe(HEALTH.off);
    expect(healthOf(viewAt('2026-12-11T11:59:00Z', null), now), 'cron ticks on').toBe(HEALTH.noRunner);
    expect(healthOf(viewAt('2026-12-11T11:02:00Z', null), now), 'cron stopped').toBe(HEALTH.stopped);
  });
});

describe('what a runner sends', () => {
  test('a list of live agents holding anything but ids is refused whole, as a missing one is', async () => {
    const { parseSeen } = await import('./tick');
    expect(parseSeen(JSON.stringify({ token: 'tok', agents: ['a'] }))?.agents).toEqual(['a']);
    expect([true, 'yes', undefined].map((slept) => parseSeen(JSON.stringify({ token: 'tok', agents: [], slept }))?.slept)).toEqual([true, undefined, undefined]);
    expect([true, undefined].map((noWeb) => parseSeen(JSON.stringify({ token: 'tok', agents: [], noWeb }))?.noWeb)).toEqual([true, undefined]);
    expect(parseSeen(JSON.stringify({ token: 'tok', agents: [{ id: 'a' }] }))).toBeNull();
    expect(parseSeen(JSON.stringify({ token: 'tok', agents: ['a', ''] }))).toBeNull();
    expect(parseSeen(JSON.stringify({ token: 'tok' }))).toBeNull();
  });
});
