import { afterAll, describe, expect, test } from 'bun:test';
import {
  EMPTY_BOOK,
  EVENTS_KEPT,
  dayOf,
  hasJob,
  jobOf,
  parseBook,
  readBook,
  updateBook,
  withJob,
  type BookFiles,
  type JobBook
} from '@/responsibilities/ledger';
import { EMPTY_STATE, NO_POLICY, type ResponsibilityState, type Run } from '@/responsibilities/rules';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const base = mkdtempSync(join(tmpdir(), 'job-book-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const bookIn = (name: string): BookFiles => {
  const folder = mkdtempSync(join(base, `${name}-`));
  return { jobs: join(folder, 'ledger', 'jobs.json'), runs: join(folder, 'live', 'heartbeat', 'runs.json') };
};

const changeJob = (name: string, change: (state: ResponsibilityState) => ResponsibilityState, path: BookFiles): void =>
  updateBook((book) => ({ next: withJob(book, name, change(jobOf(book, name))), result: undefined }), path);

// Each writer waits for a shared start time, so both run their updates over the same window.
const writer = (path: BookFiles, job: string, count: number, startAt: number): Bun.Subprocess<'ignore', 'pipe', 'pipe'> =>
  Bun.spawn(
    [
      process.execPath,
      '-e',
      [
        `import { jobOf, updateBook, withJob } from ${JSON.stringify(resolve(PLUGIN_SOURCE_ROOT, 'src', 'responsibilities', 'ledger.ts'))};`,
        `const wait = ${startAt} - Date.now();`,
        'if (wait > 0) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait); }',
        `Array.from({ length: ${count} }).forEach(() =>`,
        `  updateBook((book) => ({ next: withJob(book, ${JSON.stringify(job)}, { ...jobOf(book, ${JSON.stringify(job)}), runsToday: jobOf(book, ${JSON.stringify(job)}).runsToday + 1 }), result: undefined }), ${JSON.stringify(path)})`,
        ');'
      ].join('\n')
    ],
    {
      cwd: PLUGIN_SOURCE_ROOT,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: dirname(process.execPath), HOME: base, AGENT_HOME: process.env.AGENT_HOME ?? '' }
    }
  );

describe('the job book', () => {
  test('a missing book reads as empty, and every job in it as the empty state', () => {
    const path = bookIn('missing');
    expect(readBook(path)).toEqual(EMPTY_BOOK);
    expect(jobOf(readBook(path), 'never-ran')).toEqual(EMPTY_STATE);
    expect(dayOf(readBook(path), '2026-12-10')).toEqual({ day: '2026-12-10', runs: 0, notifications: 0 });
  });

  test('one job changes without touching another, and the day counts only for its own day', () => {
    const path = bookIn('two-jobs');
    changeJob('my-prs', (state) => ({ ...state, state: 'waiting', waitingOn: 'CI on #412' }), path);
    changeJob('reviews', (state) => ({ ...state, runsToday: 2 }), path);
    updateBook(
      (book) => ({ next: { ...book, day: { day: '2026-12-09', runs: 7, notifications: 3 } }, result: undefined }),
      path
    );
    const book = readBook(path);
    expect(jobOf(book, 'my-prs')).toMatchObject({ state: 'waiting', waitingOn: 'CI on #412' });
    expect(jobOf(book, 'reviews').runsToday).toBe(2);
    expect(dayOf(book, '2026-12-10')).toEqual({ day: '2026-12-10', runs: 0, notifications: 0 });
    expect(dayOf(book, '2026-12-09')).toEqual({ day: '2026-12-09', runs: 7, notifications: 3 });
  });

  test('two processes updating different jobs at once keep both changes', async () => {
    const path = bookIn('interleaved');
    const count = 50;
    const startAt = Date.now() + 1_000;
    const writers = [writer(path, 'my-prs', count, startAt), writer(path, 'reviews', count, startAt)];
    const codes = await Promise.all(writers.map((proc) => proc.exited));
    const errors = await Promise.all(writers.map((proc) => new Response(proc.stderr).text()));
    expect(errors).toEqual(['', '']);
    expect(codes).toEqual([0, 0]);
    const book = readBook(path);
    expect([jobOf(book, 'my-prs').runsToday, jobOf(book, 'reviews').runsToday]).toEqual([count, count]);
  }, 20_000);

  test('a book that will not parse reads as empty and is never written over', () => {
    const path = bookIn('corrupt');
    mkdirSync(dirname(path.jobs), { recursive: true });
    writeFileSync(path.jobs, '{ not json');
    expect(readBook(path)).toEqual(EMPTY_BOOK);
    expect(() => changeJob('my-prs', (state) => state, path)).toThrow('is not valid JSON');
    expect(readFileSync(path.jobs, 'utf-8')).toBe('{ not json');
  });

  test('a live half that will not parse costs only the runs going now: the tick goes on and writes it afresh', () => {
    const path = bookIn('live-corrupt');
    mkdirSync(dirname(path.runs), { recursive: true });
    writeFileSync(path.runs, '{ not json');
    changeJob('my-prs', (state) => ({ ...state, lastLine: 'ticked' }), path);
    expect(jobOf(readBook(path), 'my-prs').lastLine).toBe('ticked');
    expect(JSON.parse(readFileSync(path.runs, 'utf-8'))).toEqual({ jobs: {}, events: [], revision: 1 });
  });

  test('refuses a name that could leave its entry, and leaves out entries that are not a job state', () => {
    const path = bookIn('names');
    expect(() => changeJob('../escape', (state) => state, path)).toThrow('not a responsibility name');
    const parsed = parseBook(
      { jobs: { 'my-prs': { state: 'idle', runsToday: 0, history: [] }, Bad: EMPTY_STATE, junk: { state: 'sleeping' } } },
      { events: Array.from({ length: EVENTS_KEPT + 5 }, (_, i) => `e-${i}`) }
    );
    expect(Object.keys(parsed.jobs)).toEqual(['my-prs']);
    expect(parsed.events).toHaveLength(EVENTS_KEPT);
    expect(parsed.events[0]).toBe('e-5');
  });

  test('what should survive a restore is tracked apart from what matters only while something runs', () => {
    const path = bookIn('halves');
    const record = { runId: 'my-prs-1', at: '2026-12-10T04:00:00Z', outcome: 'quiet' as const, line: 'nothing new' };
    const run = {
      id: 'my-prs-2',
      job: 'my-prs',
      kind: 'agent' as const,
      trigger: 'github.pull_request.opened',
      startedAt: '2026-12-10T05:00:00Z',
      deadlineAt: '2026-12-10T05:15:00Z',
      runner: 'tok',
      agent: { type: 'acme:resp-my-prs' },
      prompt: 'Review the event: SECRET-PAYLOAD',
      policy: { ...NO_POLICY, worktrees: ['/abs/worktree'] }
    };
    const pending = { trigger: 'review.request', at: '2026-12-10T04:59:00Z', events: [{ kind: 'review.request', source: 'acme', at: '2026-12-10T04:59:00Z', data: { title: 'SECRET-PAYLOAD' } }] };
    const book: JobBook = {
      day: { day: '2026-12-10', runs: 2, notifications: 1 },
      jobs: {
        'my-prs': { ...EMPTY_STATE, history: [record], lastRunAt: record.at, seenStatus: 'active', fingerprint: 'fp', run },
        reviews: { ...EMPTY_STATE, pending, pilotSince: '2026-12-01T00:00:00Z', needs: 'a decision' },
        brain: { ...EMPTY_STATE, triedAt: '2026-12-10T03:00:00Z', retried: true }
      },
      events: ['event-1'],
      settleUntil: '2026-12-10T05:02:00Z',
      wokeAt: '2026-12-10T05:00:00Z',
      offAt: '2026-12-10T05:00:00Z',
      revision: 0
    };
    updateBook(() => ({ next: book, result: undefined }), path);
    const durable = readFileSync(path.jobs, 'utf-8');
    expect(durable).not.toContain('SECRET-PAYLOAD');
    expect(durable).not.toContain('/abs/worktree');
    expect(JSON.parse(durable)).toEqual({
      day: book.day,
      jobs: {
        'my-prs': { ...EMPTY_STATE, history: [record], lastRunAt: record.at, seenStatus: 'active', fingerprint: 'fp' },
        reviews: { ...EMPTY_STATE, pilotSince: '2026-12-01T00:00:00Z', needs: 'a decision' },
        brain: EMPTY_STATE
      }
    });
    expect(JSON.parse(readFileSync(path.runs, 'utf-8'))).toEqual({
      jobs: { 'my-prs': { run }, reviews: { pending }, brain: { triedAt: '2026-12-10T03:00:00Z', retried: true } },
      events: ['event-1'],
      settleUntil: book.settleUntil,
      wokeAt: book.wokeAt,
      offAt: book.offAt,
      revision: 1
    });
    expect(readBook(path)).toEqual({ ...book, revision: 1 });
    rmSync(path.runs);
    const restored = jobOf(readBook(path), 'my-prs');
    expect([restored.history, restored.run]).toEqual([[record], undefined]);
  });

  test('a live field in the wrong shape is dropped alone, so the rest of the book still reads', () => {
    const policy = { ...NO_POLICY, worktrees: ['/abs/tree'] };
    const run: Run = { id: 'r-1', job: 'my-prs', kind: 'agent', trigger: 'schedule', startedAt: '2026-12-10T04:00:00Z', deadlineAt: '2026-12-10T04:15:00Z', runner: 'tok', agent: { type: 'acme:x' }, policy };
    const event = { kind: 'review.request', source: 'acme', at: '2026-12-10T05:00:00Z', data: { title: 'review-421' } };
    const parsed = parseBook(
      { jobs: { 'my-prs': { ...EMPTY_STATE, worktrees: {} }, reviews: EMPTY_STATE } },
      {
        jobs: {
          'my-prs': { run: { ...run, policy: { ...policy, worktrees: {} } }, pending: { trigger: 'review.request', at: '2026-12-10T04:00:00Z', events: {} }, triedAt: '2026-12-10T04:30:00Z' },
          reviews: { run, pending: { trigger: 'review.request', at: 'a', events: [event, { kind: 1 }] } },
          triage: { pending: { trigger: 'review.request', at: '2026-12-10T04:00:00Z', events: [event], dropped: 2 } }
        },
        revision: 7
      }
    );
    expect(jobOf(parsed, 'my-prs')).toEqual({ ...EMPTY_STATE, triedAt: '2026-12-10T04:30:00Z' });
    expect([jobOf(parsed, 'reviews').run, jobOf(parsed, 'reviews').pending]).toEqual([run, undefined]);
    expect(jobOf(parsed, 'triage').pending).toEqual({ trigger: 'review.request', at: '2026-12-10T04:00:00Z', events: [event], dropped: 2 });
    expect(parsed.revision).toBe(7);
  });

  test('every change moves the revision on by one, and a change to nothing leaves it', () => {
    const path = bookIn('revision');
    changeJob('my-prs', (state) => ({ ...state, lastLine: 'one' }), path);
    updateBook((book) => ({ next: { ...book, events: ['e-1'] }, result: undefined }), path);
    expect(readBook(path).revision).toBe(2);
    changeJob('my-prs', (state) => state, path);
    expect(readBook(path).revision).toBe(2);
  });

  test('a job named after an inherited property reads as the empty state until the book holds its own', () => {
    expect(jobOf(EMPTY_BOOK, 'constructor')).toEqual(EMPTY_STATE);
    expect(hasJob(EMPTY_BOOK, 'constructor')).toBe(false);
    const path = bookIn('constructor');
    changeJob('constructor', (state) => ({ ...state, runsToday: 3 }), path);
    expect(hasJob(readBook(path), 'constructor')).toBe(true);
    expect(jobOf(readBook(path), 'constructor').runsToday).toBe(3);
  });

  test('a run its history already records as ended is over, whatever the live half still says', () => {
    const run: Run = { id: 'r-9', job: 'my-prs', kind: 'agent', trigger: 'schedule', startedAt: '2026-12-10T04:00:00Z', deadlineAt: '2026-12-10T04:15:00Z', runner: 'tok', prompt: 'Go.', agent: { type: 'acme:x' }, policy: NO_POLICY };
    const record = { runId: 'r-9', at: '2026-12-10T04:10:00Z', outcome: 'quiet' as const, line: 'nothing new' };
    const parsed = parseBook({ jobs: { 'my-prs': { ...EMPTY_STATE, history: [record] } } }, { jobs: { 'my-prs': { run } } });
    expect([jobOf(parsed, 'my-prs').run, jobOf(parsed, 'my-prs').history]).toEqual([undefined, [record]]);
  });

  test("a stored time that isn't one is dropped with its field, so the tick can still read the clock", () => {
    const run: Run = { id: 'r-1', job: 'my-prs', kind: 'agent', trigger: 'schedule', startedAt: '2026-12-10T04:00:00Z', deadlineAt: 'invalid', runner: 'tok', agent: { type: 'acme:x' }, policy: NO_POLICY };
    const parsed = parseBook({ jobs: {} }, { jobs: { 'my-prs': { run } }, wokeAt: 'soon', settleUntil: '2026-12-10T04:02:00Z' });
    expect(jobOf(parsed, 'my-prs').run).toBeUndefined();
    expect([parsed.wokeAt, parsed.settleUntil]).toEqual([undefined, '2026-12-10T04:02:00Z']);
  });
});
