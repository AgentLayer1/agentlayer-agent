import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pluginName } from '../../../src/shared/naming';

const SCRIPT = resolve(import.meta.dir, '1.4.0.ts');
const DAY_MS = 24 * 60 * 60_000;

const homes: string[] = [];
afterAll(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })));

const proposal = (id: string, title: string) => ({ id, title, state: 'waiting' });

const TODAY = new Date().toISOString().slice(0, 10);

const jobState = (fields: Record<string, unknown> = {}) => ({ state: 'idle', runsToday: 1, history: [], lastLine: 'quiet: nothing owed', ...fields });

const REQUEST = '.state/responsibilities/requests/pr-replies.run.20261211040000000.json';

const backupFolders = Array.from({ length: 12 }, (_, i) => `.state/updates/1.3.${i}-to-1.3.${i + 1}-2026120${i % 10}-0900${String(i).padStart(2, '0')}/AGENTS.md`);

const OLD_HOME: Record<string, string> = {
  '.state/version.json': JSON.stringify({ plugin: pluginName(), templateVersion: '1.3.1' }),
  '.state/proposals.json': JSON.stringify({ proposals: [proposal('p-1', 'Reply to Ada')] }),
  '.state/notes.json': JSON.stringify({ notes: [{ id: 'n-1', title: 'Found a' }], ranAt: { brain: '2026-12-01' } }),
  '.state/notices.json': JSON.stringify({ streaks: { sync: 2 }, snoozedThrough: {} }),
  '.state/lint.md': '# Knowledge Lint Report\n',
  '.state/attention/queue.json': '{}',
  '.state/appstore/123.json': '{}',
  '.state/work.json': '{}',
  '.state/responsibilities/_roots.json': '{}',
  '.state/responsibilities/pr-replies.json': JSON.stringify(jobState()),
  '.state/responsibilities/_day.json': JSON.stringify({ day: TODAY, runs: 3, notifications: 1 }),
  [REQUEST]: JSON.stringify({ name: 'pr-replies', verb: 'run', at: '2026-12-11T04:00:00.000Z' }),
  '.state/responsibilities/roots.json': JSON.stringify({ at: 1765000000000, plugins: ['/plugins/acme/extensions/responsibilities'] }),
  '.state/responsibilities/day.json': JSON.stringify({ day: '2026-12-09', runs: 2, notifications: 0 }),
  '.state/responsibilities/scratch/pr-replies/brief.md': 'brief\n',
  '.state/live/claude-abc.json': '{}',
  '.state/conversations/abc.json': '{"ackedSize":3}',
  '.state/capture-pending.jsonl': '{"sessionId":"abc"}\n',
  '.state/proposals/p-1.prompt': 'fresh prompt\n',
  '.state/proposals/p-0.prompt': 'old prompt\n',
  '.state/review.json': '{}',
  '.state/review.json.bak-20261101': '{}',
  '.state/.DS_Store': '',
  '.state/cadence.json': '{"sync":"2026-12-01"}',
  '.state/updates/notes.md': 'loose\n',
  ...Object.fromEntries(backupFolders.map((path) => [path, 'backup\n']))
};

const makeHome = (files: Record<string, string>): string => {
  const home = mkdtempSync(join(tmpdir(), 'migrate-140-'));
  homes.push(home);
  Object.entries(files).forEach(([rel, content]) => {
    mkdirSync(dirname(join(home, rel)), { recursive: true });
    writeFileSync(join(home, rel), content);
  });
  mkdirSync(join(home, '.state', 'config'), { recursive: true });
  const old = new Date(Date.now() - 2 * DAY_MS);
  utimesSync(join(home, '.state', 'proposals', 'p-0.prompt'), old, old);
  backupFolders.forEach((path, i) => {
    const at = new Date(Date.now() - (30 - i) * DAY_MS);
    utimesSync(join(home, dirname(path)), at, at);
  });
  return home;
};

interface Report {
  ok: boolean;
  error?: string;
  merged: string[];
  moved: string[];
  deleted: string[];
  pruned: string[];
  conflicts: string[];
  codexModel: { action: string; model?: unknown };
}

const run = (home: string, options: Record<string, unknown> = {}): { code: number | null; report: Report } => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENT_')));
  const result = spawnSync(process.execPath, [SCRIPT], {
    env: { ...env, AGENT_HOME: home, AGENT_UPGRADE_OPTIONS: JSON.stringify(options) },
    encoding: 'utf-8'
  });
  return { code: result.status, report: JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') };
};

const read = (home: string, rel: string): string => readFileSync(join(home, rel), 'utf-8');
const json = (home: string, rel: string): unknown => JSON.parse(read(home, rel));
const has = (home: string, rel: string): boolean => existsSync(join(home, rel));
const updates = (home: string): string[] => readdirSync(join(home, '.state', 'updates')).sort();

describe('1.4.0 migration', () => {
  test('moves every file into its drawer and writes the layout last', () => {
    const home = makeHome(OLD_HOME);
    const { code, report } = run(home);
    expect(code).toBe(0);
    expect(report.ok).toBe(true);
    expect(report.merged).toHaveLength(5);
    expect(report.conflicts).toEqual([]);

    expect(json(home, '.state/ledger/proposals.json')).toEqual({ proposals: [proposal('p-1', 'Reply to Ada')] });
    expect(json(home, '.state/ledger/notes.json')).toEqual({ notes: [{ id: 'n-1', title: 'Found a' }], ranAt: { brain: '2026-12-01' } });
    expect(json(home, '.state/ledger/notices.json')).toEqual({ streaks: { sync: 2 }, snoozedThrough: {} });
    ['proposals.json', 'notes.json', 'notices.json'].forEach((name) =>
      expect(read(home, `.state/${name}/MOVED`)).toBe(`moved to .state/ledger/${name} by the 1.4.0 upgrade; restart this session\n`)
    );
    expect(json(home, '.state/ledger/layout.json')).toEqual({ layout: 2 });

    [
      '.state/lint.md',
      '.state/attention',
      '.state/appstore',
      '.state/work.json',
      '.state/responsibilities/_roots.json',
      '.state/live/claude-abc.json',
      '.state/responsibilities/roots.json',
      '.state/responsibilities/day.json',
      '.state/review.json.bak-20261101',
      '.state/.DS_Store',
      '.state/config',
      '.state/conversations',
      '.state/capture-pending.jsonl',
      '.state/responsibilities/scratch',
      '.state/proposals'
    ].forEach((rel) => expect([rel, has(home, rel)]).toEqual([rel, false]));

    expect(read(home, '.state/live/capture/conversations/abc.json')).toBe('{"ackedSize":3}');
    expect(read(home, '.state/live/capture/capture-pending.jsonl')).toBe('{"sessionId":"abc"}\n');
    expect(has(home, '.state/live/capture/capture.lock')).toBe(false);
    expect(read(home, '.state/live/scratch/pr-replies/brief.md')).toBe('brief\n');
    expect(read(home, '.state/live/prompts/p-1.prompt')).toBe('fresh prompt\n');
    expect(has(home, '.state/live/prompts/p-0.prompt')).toBe(false);

    expect(json(home, '.state/ledger/jobs.json')).toEqual({
      day: { day: TODAY, runs: 3, notifications: 1 },
      jobs: { 'pr-replies': jobState() }
    });
    expect(json(home, '.state/live/heartbeat/runs.json'), "the fold carries no live state, only the book's revision").toEqual({ jobs: {}, events: [], revision: 1 });
    expect(has(home, '.state/responsibilities')).toBe(false);
    const [event] = readdirSync(join(home, '.state', 'inbox')).filter((name) => name.endsWith('.json'));
    expect(json(home, `.state/inbox/${event}`)).toMatchObject({ v: 1, kind: 'run', source: 'upgrade', job: 'pr-replies', at: '2026-12-11T04:00:00.000Z' });
    expect(read(home, '.state/review.json')).toBe('{}');
    expect(read(home, '.state/cadence.json')).toBe('{"sync":"2026-12-01"}');
    expect(report.pruned).toEqual([]);
    expect(updates(home)).toHaveLength(12 + 2);
    const backup = updates(home).find((name) => name.startsWith('1.3.1-to-1.4.0-'));
    expect(backup).toBeDefined();
    expect(read(home, `.state/updates/${backup}/.state/proposals.json`)).toBe(OLD_HOME['.state/proposals.json']);
  });

  test('a second run changes nothing', () => {
    const home = makeHome(OLD_HOME);
    run(home);
    const lock = JSON.stringify({ token: 'tok', session: 's-1', title: 'Ada · main', since: '', beatAt: '', every: 55 });
    writeFileSync(join(home, '.state', 'live', 'heartbeat', 'runner.json'), lock);
    const before = updates(home);
    const book = read(home, '.state/ledger/jobs.json');
    const inbox = readdirSync(join(home, '.state', 'inbox'));
    const { code, report } = run(home);
    expect(code).toBe(0);
    expect(report).toMatchObject({ ok: true, merged: [], moved: [], deleted: [], pruned: [], conflicts: [] });
    expect(updates(home)).toEqual(before);
    expect(read(home, '.state/live/heartbeat/runner.json')).toBe(lock);
    expect(read(home, '.state/ledger/jobs.json')).toBe(book);
    expect(readdirSync(join(home, '.state', 'inbox'))).toEqual(inbox);
  });

  test("job files fold into the book, an entry already there winning; a stale day is dropped and an unreadable file stays", () => {
    const home = makeHome({
      ...OLD_HOME,
      '.state/responsibilities/my-prs.json': JSON.stringify(jobState({ lastLine: 'old' })),
      '.state/responsibilities/broken.json': '{"state":"sleeping"}',
      '.state/responsibilities/_day.json': JSON.stringify({ day: '2026-01-01', runs: 9, notifications: 9 }),
      '.state/ledger/jobs.json': JSON.stringify({ day: { day: '', runs: 0, notifications: 0 }, jobs: { 'my-prs': jobState({ lastLine: 'new' }) }, events: [] })
    });
    const { code, report } = run(home);
    expect(code).toBe(0);
    const book = json(home, '.state/ledger/jobs.json');
    expect(book).toEqual({
      day: { day: '', runs: 0, notifications: 0 },
      jobs: { 'my-prs': jobState({ lastLine: 'new' }), 'pr-replies': jobState() }
    });
    expect(report.conflicts).toEqual([
      '.state/responsibilities/broken.json: not a job\'s state; left in place',
      "jobs.json: my-prs (kept the ledger's copy)"
    ]);
    expect(report.deleted).toContain('.state/responsibilities/_day.json');
    expect(readdirSync(join(home, '.state', 'responsibilities'))).toEqual(['broken.json']);
  });

  test('a job an old tab may still be running refuses the upgrade, changing nothing; once that tab has given up, it folds as idle, lost', () => {
    const running = (since: Date): string => JSON.stringify(jobState({ state: 'running', since: since.toISOString() }));
    const files = { ...OLD_HOME, '.state/responsibilities/pr-replies.json': running(new Date(Date.now() - 10 * 60_000)) };
    const refused = makeHome(files);
    const { code, report } = run(refused);
    expect(code).not.toBe(0);
    expect(report.ok).toBe(false);
    expect(report.error).toContain('pr-replies');
    expect(read(refused, '.state/proposals.json')).toBe(OLD_HOME['.state/proposals.json']);
    expect(read(refused, '.state/responsibilities/pr-replies.json')).toBe(files['.state/responsibilities/pr-replies.json']);
    expect(has(refused, '.state/ledger')).toBe(false);
    expect(updates(refused)).toHaveLength(13);

    expect(run(refused, { cutOffRunning: true }).code, 'no option overrides it').not.toBe(0);

    const lost = makeHome({ ...files, '.state/responsibilities/pr-replies.json': running(new Date(Date.now() - 66 * 60_000)) });
    expect(run(lost).code).toBe(0);
    const book = json(lost, '.state/ledger/jobs.json');
    expect(book).toMatchObject({ jobs: { 'pr-replies': { state: 'idle', lastLine: 'error: lost before the 1.4.0 upgrade' } } });
    expect(JSON.stringify(book)).not.toContain('since');
  });

  test('each pending Run now becomes one inbox event for its job, and a malformed request stays put', () => {
    const home = makeHome({
      ...OLD_HOME,
      '.state/responsibilities/requests/reviews.run.20261211050000000.json': JSON.stringify({ name: 'reviews', verb: 'run', at: '2026-12-11T05:00:00.000Z' }),
      '.state/responsibilities/requests/odd.json': JSON.stringify({ name: '../x', verb: 'run', at: 'now' })
    });
    const { report } = run(home);
    const events = readdirSync(join(home, '.state', 'inbox'))
      .filter((name) => name.endsWith('.json'))
      .map((name) => json(home, `.state/inbox/${name}`));
    const jobs = events.map((event) => (typeof event === 'object' && event !== null && 'job' in event ? String(event.job) : ''));
    expect(jobs.sort()).toEqual(['pr-replies', 'reviews']);
    expect(has(home, REQUEST)).toBe(false);
    expect(report.conflicts).toEqual(['.state/responsibilities/requests/odd.json: not a Run now request; left in place']);
  });

  test("the old deck's path becomes a folder, so an old session's write there fails instead of replacing it", () => {
    const home = makeHome(OLD_HOME);
    run(home);
    const tmp = join(home, '.state', 'notices.json.tmp');
    writeFileSync(tmp, '{}');
    expect(() => renameSync(tmp, join(home, '.state', 'notices.json')), "1.3's atomic write").toThrow();
  });

  test('a deck old code wrote after the claim is left and reported, then merged by the next run', () => {
    const home = makeHome({
      ...OLD_HOME,
      '.state/proposals.json.upgrade-claimed': JSON.stringify({ proposals: [proposal('p-1', 'Reply to Ada')] }),
      '.state/proposals.json': JSON.stringify({ proposals: [proposal('p-9', 'Written since the claim')] })
    });
    const first = run(home);
    expect(first.code).toBe(0);
    expect(first.report.conflicts).toEqual([
      '.state/proposals.json: a session still on old code wrote it during the upgrade; restart open sessions and run the upgrade again'
    ]);
    expect(json(home, '.state/proposals.json'), 'left as old code wrote it').toEqual({ proposals: [proposal('p-9', 'Written since the claim')] });
    const second = run(home);
    expect(second.report.conflicts).toEqual([]);
    expect(json(home, '.state/ledger/proposals.json')).toEqual({ proposals: [proposal('p-9', 'Written since the claim'), proposal('p-1', 'Reply to Ada')] });
    expect(has(home, '.state/proposals.json/MOVED')).toBe(true);
  });

  test('a conversation cursor a session already rewrote at its new path wins, with no conflict left behind', () => {
    const home = makeHome({ ...OLD_HOME, '.state/live/capture/conversations/abc.json': '{"ackedSize":9}' });
    const { report } = run(home);
    expect(report.conflicts).toEqual([]);
    expect(read(home, '.state/live/capture/conversations/abc.json')).toBe('{"ackedSize":9}');
    expect(has(home, '.state/conversations')).toBe(false);
  });

  test('a deck at both paths merges by id, the ledger winning, and the old path then holds the marker', () => {
    const home = makeHome({
      ...OLD_HOME,
      '.state/proposals.json': JSON.stringify({ proposals: [proposal('p-1', 'Old title'), proposal('p-2', 'Only old')] }),
      '.state/ledger/proposals.json': JSON.stringify({ proposals: [proposal('p-1', 'New title'), proposal('p-3', 'Only new')] }),
      '.state/notices.json': JSON.stringify({ streaks: { sync: 2, lint: 1 }, snoozedThrough: { sync: '2026-12-01' } }),
      '.state/ledger/notices.json': JSON.stringify({ streaks: { sync: 0 }, snoozedThrough: {} })
    });
    const { report } = run(home);
    expect(json(home, '.state/ledger/proposals.json')).toEqual({
      proposals: [proposal('p-1', 'New title'), proposal('p-2', 'Only old'), proposal('p-3', 'Only new')]
    });
    expect(json(home, '.state/ledger/notices.json')).toEqual({ streaks: { sync: 0, lint: 1 }, snoozedThrough: { sync: '2026-12-01' } });
    expect(report.conflicts).toEqual(["proposals.json: p-1 (kept the ledger's copy)"]);
    expect(read(home, '.state/proposals.json/MOVED')).toStartWith('moved to .state/ledger/proposals.json');
  });

  test('a sync running now refuses, changing nothing', () => {
    const home = makeHome({ ...OLD_HOME, '.state/sync.lock': '{}' });
    const { code, report } = run(home);
    expect(code).not.toBe(0);
    expect(report.ok).toBe(false);
    expect(report.error).toContain('sync.lock');
    expect(read(home, '.state/proposals.json')).toBe(OLD_HOME['.state/proposals.json']);
    expect(has(home, '.state/ledger')).toBe(false);
    expect(has(home, '.state/lint.md')).toBe(true);
    expect(updates(home)).toHaveLength(13);
  });

  test('a sync lock untouched for an hour is gone, so the upgrade runs', () => {
    const home = makeHome({ ...OLD_HOME, '.state/sync.lock': '{}' });
    const old = new Date(Date.now() - 2 * 60 * 60_000);
    utimesSync(join(home, '.state', 'sync.lock'), old, old);
    const { code, report } = run(home);
    expect(code).toBe(0);
    expect(report.deleted).toContain('.state/sync.lock');
    expect(has(home, '.state/sync.lock')).toBe(false);
  });

  test('a re-run after a crash finds the jobs it folded already in the book, and reports no clash', () => {
    const home = makeHome({
      ...OLD_HOME,
      '.state/ledger/jobs.json': JSON.stringify({ day: { day: TODAY, runs: 3, notifications: 1 }, jobs: { 'pr-replies': jobState() }, events: [] })
    });
    const { code, report } = run(home);
    expect(code).toBe(0);
    expect(report.conflicts).toEqual([]);
    expect(report.merged).not.toContain('.state/responsibilities/_day.json → .state/ledger/jobs.json');
    expect(report.deleted).toContain('.state/responsibilities/_day.json');
  });

  test('the old review backups are copied into the upgrade backup before they go', () => {
    const home = makeHome(OLD_HOME);
    run(home);
    const backup = updates(home).find((name) => name.startsWith('1.3.1-to-1.4.0-'));
    expect(read(home, `.state/updates/${backup}/.state/review.json.bak-20261101`)).toBe('{}');
  });

  test('a capture queue moves by appending, so lines already at the target are kept', () => {
    const home = makeHome({ ...OLD_HOME, '.state/live/capture/capture-pending.jsonl': '{"sessionId":"new"}\n' });
    run(home);
    expect(read(home, '.state/live/capture/capture-pending.jsonl')).toBe('{"sessionId":"new"}\n{"sessionId":"abc"}\n');
  });

  test('a queue a stopped run claimed but never appended is drained by the next, beside the queue written since', () => {
    const home = makeHome({ ...OLD_HOME, '.state/capture-pending.jsonl.upgrade-fragment': '{"sessionId":"claimed"}\n' });
    const { code } = run(home);
    expect(code).toBe(0);
    expect(read(home, '.state/live/capture/capture-pending.jsonl')).toBe('{"sessionId":"claimed"}\n{"sessionId":"abc"}\n');
    expect(readdirSync(join(home, '.state')).filter((name) => name.startsWith('capture-pending'))).toEqual([]);
  });

  test('every line an old session appends to the old queue during the upgrade reaches the new one after a re-run', async () => {
    const home = makeHome(OLD_HOME);
    const queue = join(home, '.state', 'capture-pending.jsonl');
    const lines = 300;
    const writer = Bun.spawn([
      process.execPath,
      '-e',
      `import { appendFileSync } from 'node:fs'; for (let i = 0; i < ${lines}; i++) { appendFileSync(${JSON.stringify(queue)}, JSON.stringify({ n: i }) + '\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1); }`
    ]);
    const during = run(home);
    expect(await writer.exited).toBe(0);
    const after = run(home);
    expect([during.code, after.code]).toEqual([0, 0]);
    const moved = read(home, '.state/live/capture/capture-pending.jsonl').split('\n').filter((line) => line.includes('"n"'));
    expect(moved).toHaveLength(lines);
    expect(has(home, '.state/capture-pending.jsonl')).toBe(false);
  }, 30_000);

  test('a line an old session was writing as the upgrade claimed the queue still reaches the new one', async () => {
    const home = makeHome(OLD_HOME);
    const queue = join(home, '.state', 'capture-pending.jsonl');
    const ready = join(home, 'writer-ready');
    writeFileSync(queue, '{"sessionId":"before"}\n');
    // Opens the queue before the claim and writes only once the upgrade has renamed it, as a session whose append was
    // mid-flight does: its line lands in the claimed file.
    const writer = Bun.spawn([
      process.execPath,
      '-e',
      `import { closeSync, fstatSync, openSync, statSync, writeFileSync, writeSync } from 'node:fs';
       const fd = openSync(${JSON.stringify(queue)}, 'a');
       const inode = fstatSync(fd).ino;
       writeFileSync(${JSON.stringify(ready)}, '');
       const claimed = () => { try { return statSync(${JSON.stringify(queue)}).ino !== inode; } catch { return true; } };
       while (!claimed()) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1); }
       writeSync(fd, '{"sessionId":"late"}\\n');
       closeSync(fd);`
    ]);
    while (!existsSync(ready)) {
      await Bun.sleep(1);
    }
    expect(run(home).code).toBe(0);
    expect(await writer.exited).toBe(0);
    expect(read(home, '.state/live/capture/capture-pending.jsonl')).toBe('{"sessionId":"before"}\n{"sessionId":"late"}\n');
  }, 30_000);

  test('a job named roots or day is read by what it holds: its history folds and is backed up, and its run refuses the upgrade', () => {
    const history = [{ at: '2026-12-10T04:50:00Z', seconds: 1, outcome: 'quiet', line: 'Earlier review' }];
    const files = {
      ...OLD_HOME,
      '.state/responsibilities/roots.json': JSON.stringify(jobState({ history })),
      '.state/responsibilities/day.json': JSON.stringify(jobState({ history }))
    };
    const home = makeHome(files);
    const { code, report } = run(home);
    expect([code, report.conflicts]).toEqual([0, []]);
    expect(json(home, '.state/ledger/jobs.json')).toMatchObject({ jobs: { roots: { history }, day: { history }, 'pr-replies': {} } });
    const backup = updates(home).find((name) => name.startsWith('1.3.1-to-1.4.0-'));
    expect(read(home, `.state/updates/${backup}/.state/responsibilities/roots.json`)).toBe(files['.state/responsibilities/roots.json']);
    expect(read(home, `.state/updates/${backup}/.state/responsibilities/day.json`)).toBe(files['.state/responsibilities/day.json']);

    const running = makeHome({ ...files, '.state/responsibilities/day.json': JSON.stringify(jobState({ state: 'running', since: new Date(Date.now() - 10 * 60_000).toISOString() })) });
    const refused = run(running);
    expect(refused.code).not.toBe(0);
    expect(refused.report.error).toContain('A job is running: day.');
    expect(has(running, '.state/responsibilities/day.json')).toBe(true);
  });

  test('roots and day files in their old cache and count shapes are deleted; one in neither shape stays', () => {
    const home = makeHome({ ...OLD_HOME, '.state/responsibilities/day.json': '{"note":"kept by hand"}' });
    const { code, report } = run(home);
    expect(code).toBe(0);
    expect(report.deleted).toContain('.state/responsibilities/roots.json');
    expect(report.conflicts).toEqual(['.state/responsibilities/day.json: not a job\'s state; left in place']);
    expect(read(home, '.state/responsibilities/day.json')).toBe('{"note":"kept by hand"}');
  });

  test('a legacy job named after an inherited property keeps its stored history', () => {
    const history = [{ at: '2026-12-10T04:50:00Z', seconds: 1, outcome: 'quiet', line: 'Legacy recorded this' }];
    const home = makeHome({ ...OLD_HOME, '.state/responsibilities/constructor.json': JSON.stringify(jobState({ history })) });
    const { code, report } = run(home);
    expect([code, report.conflicts]).toEqual([0, []]);
    expect(has(home, '.state/responsibilities/constructor.json')).toBe(false);
    expect(json(home, '.state/ledger/jobs.json')).toMatchObject({ jobs: { constructor: { history } } });
  });

  test('pruneBackups keeps the newest 10 backup folders and every loose file; without it nothing is pruned', () => {
    const home = makeHome(OLD_HOME);
    const { report } = run(home, { pruneBackups: true });
    const own = updates(home).find((name) => name.startsWith('1.3.1-to-1.4.0-'));
    expect(own).toBeDefined();
    expect(report.pruned).toHaveLength(3);
    const kept = updates(home).filter((name) => name !== 'notes.md');
    expect(kept).toHaveLength(10);
    expect(kept).toContain(own ?? '');
    expect(kept).not.toContain(dirname(backupFolders[0] ?? '').split('/').at(-1));
    expect(read(home, '.state/updates/notes.md')).toBe('loose\n');
    expect(run(makeHome(OLD_HOME)).report.pruned).toEqual([]);
  });

  test("the 1.3 heartbeat binding is deleted and reported, so a tab still bound to it stands down", () => {
    const home = makeHome({ ...OLD_HOME, '.state/heartbeat.json': JSON.stringify({ owner: 's-1@1', everyMinutes: 55, places: [] }) });
    const { code, report } = run(home);
    expect(code).toBe(0);
    expect(report.deleted).toContain('.state/heartbeat.json');
    expect(has(home, '.state/heartbeat.json')).toBe(false);
    expect(run(home).report.deleted).toEqual([]);
  });

  test("a home whose version.json names another plugin is refused", () => {
    const home = makeHome({ ...OLD_HOME, '.state/version.json': JSON.stringify({ plugin: 'acme-agent' }) });
    const { code, report } = run(home);
    expect(code).not.toBe(0);
    expect(report.error).toContain('acme-agent');
    expect(read(home, '.state/proposals.json')).toBe(OLD_HOME['.state/proposals.json']);
    expect(has(home, '.state/ledger')).toBe(false);
  });
});

describe('1.4.0 Codex model default', () => {
  const CONFIG = '.codex/config.toml';

  test('switches the old default to Astra 6.3, keeping every other line, then is a no-op', () => {
    const home = makeHome({
      ...OLD_HOME,
      [CONFIG]: 'default_permissions = "agentlayer"\nmodel = "gpt-6.2-sol" # shipped default\nmodel_reasoning_effort = "high"\n\n[tui]\nanimations = false\n'
    });
    const { code, report } = run(home);
    expect(code).toBe(0);
    expect(report.codexModel).toEqual({ action: 'switched', model: 'gpt-6.3-astra' });
    expect(read(home, CONFIG)).toBe(
      'default_permissions = "agentlayer"\nmodel = "gpt-6.3-astra" # shipped default\nmodel_reasoning_effort = "high"\n\n[tui]\nanimations = false\n'
    );
    expect(run(home).report.codexModel).toEqual({ action: 'kept', model: 'gpt-6.3-astra' });
  });

  test('keeps a model the operator chose, and a profile still on the old default', () => {
    const config = 'model = "gpt-6.2-astra"\n\n[profiles.fast]\nmodel = "gpt-6.2-sol"\n';
    const home = makeHome({ ...OLD_HOME, [CONFIG]: config });
    expect(run(home).report.codexModel).toEqual({ action: 'kept', model: 'gpt-6.2-astra' });
    expect(read(home, CONFIG)).toBe(config);
  });

  test('a top-level key in a form it cannot rewrite refuses the upgrade, changing nothing', () => {
    const config = '"model" = "gpt-6.2-sol"\n';
    const home = makeHome({ ...OLD_HOME, [CONFIG]: config });
    const { code, report } = run(home);
    expect(code).not.toBe(0);
    expect(report.error).toContain('by hand');
    expect(read(home, CONFIG)).toBe(config);
    expect(read(home, '.state/proposals.json')).toBe(OLD_HOME['.state/proposals.json']);
    expect(has(home, '.state/ledger')).toBe(false);
  });

  test('does nothing for a home not wired to Codex', () => {
    expect(run(makeHome(OLD_HOME)).report.codexModel).toEqual({ action: 'no-codex-config' });
  });
});
