import { afterAll, describe, expect, test } from 'bun:test';
import {
  EMPTY_BOOK,
  EVENTS_KEPT,
  dayOf,
  jobOf,
  parseBook,
  readBook,
  updateBook,
  withJob
} from '@/responsibilities/ledger';
import { EMPTY_STATE, type ResponsibilityState } from '@/responsibilities/rules';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const base = mkdtempSync(join(tmpdir(), 'job-book-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const bookIn = (name: string): string => join(mkdtempSync(join(base, `${name}-`)), 'jobs.json');

const changeJob = (name: string, change: (state: ResponsibilityState) => ResponsibilityState, path: string): void =>
  updateBook((book) => ({ next: withJob(book, name, change(jobOf(book, name))), result: undefined }), path);

// Each writer waits for a shared start time, so both run their updates over the same window.
const writer = (path: string, job: string, count: number, startAt: number): Bun.Subprocess<'ignore', 'pipe', 'pipe'> =>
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
    writeFileSync(path, '{ not json');
    expect(readBook(path)).toEqual(EMPTY_BOOK);
    expect(() => changeJob('my-prs', (state) => state, path)).toThrow('is not valid JSON');
    expect(readFileSync(path, 'utf-8')).toBe('{ not json');
  });

  test('refuses a name that could leave its entry, and leaves out entries that are not a job state', () => {
    const path = bookIn('names');
    expect(() => changeJob('../escape', (state) => state, path)).toThrow('not a responsibility name');
    const parsed = parseBook({
      jobs: { 'my-prs': { state: 'idle', runsToday: 0, history: [] }, Bad: EMPTY_STATE, junk: { state: 'sleeping' } },
      events: Array.from({ length: EVENTS_KEPT + 5 }, (_, i) => `e-${i}`)
    });
    expect(Object.keys(parsed.jobs)).toEqual(['my-prs']);
    expect(parsed.events).toHaveLength(EVENTS_KEPT);
    expect(parsed.events[0]).toBe('e-5');
  });
});
