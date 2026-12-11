import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { HOME_MARKER_FILES, PLUGIN_SOURCE_ROOT, RUNTIME_DIR, pluginName } from '@/shared/naming';
import { HEALTH, healthOf, LIVE_MS, TICK_MAX_MS, TICK_STALE_MS } from './health';
import type { HeartbeatView } from './view';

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

const tickIn = async (home: string, stdin = ''): Promise<{ code: number; answer: unknown; stderr: string }> => {
  const proc = Bun.spawn([process.execPath, CLI, 'heartbeat', 'tick'], {
    cwd: home,
    stdin: new TextEncoder().encode(stdin),
    stdout: 'pipe',
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '', HOME: home, AGENT_HOME: home, TZ: 'UTC' }
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ]);
  return { code, answer: stdout.trim() ? JSON.parse(stdout.trim().split('\n').at(-1) ?? 'null') : null, stderr };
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
  test('with no runner, a due card is posted, model work waits, and the view is written', async () => {
    const home = homeOf();
    const { code, answer, stderr } = await tickIn(home);
    expect(code, stderr).toBe(0);
    expect(answer).toMatchObject({ runner: false, runs: [] });
    const deck = JSON.stringify(json(home, `${RUNTIME_DIR}/ledger/proposals.json`));
    expect(deck).toContain("Set this week's goals");
    const view = json(home, `${RUNTIME_DIR}/cache/heartbeat.json`);
    expect(view).toMatchObject({ v: 1, runner: null, waiting: ['ada-reviews'] });
    expect(readFileSync(join(home, `${RUNTIME_DIR}/cache/heartbeat.js`), 'utf-8')).toStartWith(
      'window.agentlayerHeartbeat = {'
    );
  }, 60_000);

  test("with the live runner's Seen, a due job is answered as a run to spawn; its end next tick is recorded and reported", async () => {
    const home = homeOf();
    write(
      home,
      `${RUNTIME_DIR}/live/runner.json`,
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
        `${RUNTIME_DIR}/live/runner.json`,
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
    const runnerFile = join(home, `${RUNTIME_DIR}/live/runner.json`);
    const lockOf = (token: string): string =>
      JSON.stringify({ token, session: 's-1', title: 'Ada · main', since: minutesAgo(5), beatAt: minutesAgo(0), every: 55 });
    write(home, `${RUNTIME_DIR}/live/runner.json`, lockOf('tok'));
    write(home, `${RUNTIME_DIR}/inbox/bad.json`, '{');
    // Holds the book's lock until the tick has read the inbox, then hands the runner to another tab and lets go.
    const holder = Bun.spawn(
      [
        process.execPath,
        '-e',
        [
          "import { existsSync, rmSync, writeFileSync } from 'node:fs';",
          `const lock = ${JSON.stringify(join(home, `${RUNTIME_DIR}/ledger/jobs.json.lock`))};`,
          'writeFileSync(lock, `${process.pid} holder`);',
          "console.log('held');",
          `const until = Date.now() + 10_000;`,
          `while (!existsSync(${JSON.stringify(join(home, `${RUNTIME_DIR}/inbox/rejected/bad.json`))}) && Date.now() < until) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); }`,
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

  test('refuses a home still on the old layout', async () => {
    const home = homeOf();
    rmSync(join(home, `${RUNTIME_DIR}/ledger/layout.json`));
    const { code, stderr } = await tickIn(home);
    expect(code).toBe(1);
    expect(stderr).toContain(`This home's state is on the old layout; run /${pluginName()}:upgrade first.`);
  }, 60_000);
});

describe('heartbeat tick, in process', () => {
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
    } finally {
      process.env.AGENT_HOME = saved;
    }
  }, 60_000);
});

describe('healthOf', () => {
  const now = new Date('2026-12-11T12:00:00Z');
  const ago = (ms: number): string => new Date(now.getTime() - ms).toISOString();
  const viewAt = (tickedAt: string, beatAt: string | null): HeartbeatView => ({
    v: 1,
    tickedAt,
    runner: beatAt ? { title: 'Ada · main', session: 's', beatAt } : null,
    running: [],
    waiting: [],
    next: [],
    today: { runs: 0, cap: 40, notes: { sent: 0, cap: 3 }, refreshedAt: '' },
    jobs: { 'needs-you': [], on: [], off: [] },
    recent: [],
    inbox: { waiting: 0, rejected: 0 }
  });

  test('off with no view, stopped once the last tick is seven minutes old, no runner without a fresh beat, live otherwise', () => {
    expect(healthOf(null, now)).toBe(HEALTH.off);
    expect(healthOf(viewAt('', null), now), 'a view built before any tick').toBe(HEALTH.off);
    expect(healthOf(viewAt('2026-12-11T11:52:00Z', '2026-12-11T11:59:00Z'), now)).toBe(HEALTH.stopped);
    expect(healthOf(viewAt('2026-12-11T11:59:00Z', null), now)).toBe(HEALTH.noRunner);
    expect(healthOf(viewAt('2026-12-11T11:59:00Z', '2026-12-11T11:50:00Z'), now)).toBe(HEALTH.noRunner);
    expect(healthOf(viewAt('2026-12-11T11:59:00Z', '2026-12-11T11:59:30Z'), now)).toBe(HEALTH.live);
  });

  test("its own thresholds are LIVE_MS for the runner's beat and TICK_STALE_MS for the last tick", () => {
    expect(healthOf(viewAt(ago(TICK_STALE_MS), ago(LIVE_MS)), now)).toBe(HEALTH.live);
    expect(healthOf(viewAt(ago(TICK_STALE_MS + 1), ago(0)), now)).toBe(HEALTH.stopped);
    expect(healthOf(viewAt(ago(0), ago(LIVE_MS + 1)), now)).toBe(HEALTH.noRunner);
  });

  test('a runner idling between its five-minute ticks stays live', () => {
    expect(healthOf(viewAt(ago(TICK_MAX_MS + 59_000), ago(30_000)), now)).toBe(HEALTH.live);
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
