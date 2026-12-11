import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { PLUGIN_SOURCE_ROOT } from '@/shared/naming';
import { updateJson } from './update-json';

const SCRATCH = mkdtempSync(join(tmpdir(), 'update-json-'));
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

interface Items {
  items: string[];
}

const parseItems = (data: unknown): Items => {
  const items = typeof data === 'object' && data !== null && 'items' in data && Array.isArray(data.items) ? data.items : [];
  return { items: items.filter((item): item is string => typeof item === 'string') };
};

const append = (path: string, item: string): Items =>
  updateJson(path, parseItems, (current) => {
    const next = { items: [...current.items, item] };
    return { next, result: next };
  });

const fileIn = (name: string): string => join(mkdtempSync(join(SCRATCH, `${name}-`)), 'data.json');

// Each writer waits for a shared start time, so both run their updates over the same window.
const writer = (path: string, tag: string, count: number, startAt: number): Bun.Subprocess<'ignore', 'pipe', 'pipe'> =>
  Bun.spawn(
    [
      process.execPath,
      '-e',
      [
        `import { updateJson } from ${JSON.stringify(resolve(PLUGIN_SOURCE_ROOT, 'src', 'shared', 'update-json.ts'))};`,
        `const wait = ${startAt} - Date.now();`,
        'if (wait > 0) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait); }',
        `Array.from({ length: ${count} }, (_, i) => \`${tag}-\${i}\`).forEach((item) =>`,
        `  updateJson(${JSON.stringify(path)}, (data) => ({ items: data?.items ?? [] }), (current) => ({ next: { items: [...current.items, item] }, result: undefined }))`,
        ');'
      ].join('\n')
    ],
    {
      cwd: PLUGIN_SOURCE_ROOT,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: dirname(process.execPath), HOME: SCRATCH, AGENT_HOME: process.env.AGENT_HOME ?? '' }
    }
  );

test('two processes updating one file at once keep every change', async () => {
  const path = fileIn('interleaved');
  const count = 100;
  const startAt = Date.now() + 1_000;
  const writers = [writer(path, 'a', count, startAt), writer(path, 'b', count, startAt)];
  const codes = await Promise.all(writers.map((proc) => proc.exited));
  const errors = await Promise.all(writers.map((proc) => new Response(proc.stderr).text()));
  expect(errors).toEqual(['', '']);
  expect(codes).toEqual([0, 0]);
  const { items } = parseItems(JSON.parse(readFileSync(path, 'utf-8')));
  expect(items).toHaveLength(2 * count);
  expect(new Set(items).size).toBe(2 * count);
  expect(existsSync(`${path}.lock`)).toBe(false);
}, 30_000);

test('a lease left by a process that died is taken over', () => {
  const path = fileIn('stale');
  writeFileSync(`${path}.lock`, 'a-token-nobody-holds');
  const old = new Date(Date.now() - 60_000);
  utimesSync(`${path}.lock`, old, old);
  expect(append(path, 'one').items).toEqual(['one']);
  expect(existsSync(`${path}.lock`)).toBe(false);
});

test('a lease whose holder process has exited is taken over at once, however fresh', () => {
  const path = fileIn('dead-holder');
  const gone = Bun.spawnSync([process.execPath, '--version']).pid;
  writeFileSync(`${path}.lock`, `${gone} a-token-from-a-dead-process`);
  const started = Date.now();
  expect(append(path, 'one').items).toEqual(['one']);
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(existsSync(`${path}.lock`)).toBe(false);
});

// A child process updates the file while this process holds its lease, its lock file aged to `aged` to stand in for a
// holder paused that long; the child's exit code and what the file ends as say who published.
const competeWhileHolding = (path: string, aged: Date): { child: number | null; outcome: unknown } => {
  writeFileSync(path, '{"count":0}');
  const parse = (data: unknown): { count: number } => ({
    count: typeof data === 'object' && data !== null && 'count' in data && typeof data.count === 'number' ? data.count : 0
  });
  const source = [
    `import { updateJson } from ${JSON.stringify(resolve(PLUGIN_SOURCE_ROOT, 'src', 'shared', 'update-json.ts'))};`,
    `updateJson(${JSON.stringify(path)}, (data) => ({ count: data.count }), (current) => ({ next: { count: current.count + 1 }, result: null }));`
  ].join('\n');
  const result = { child: null as number | null };
  const outcome = (() => {
    try {
      updateJson(path, parse, (current) => {
        utimesSync(`${path}.lock`, aged, aged);
        result.child = Bun.spawnSync([process.execPath, '-e', source], { cwd: PLUGIN_SOURCE_ROOT, stderr: 'pipe' }).exitCode;
        return { next: { count: current.count + 10 }, result: null };
      });
      return 'published';
    } catch (error) {
      return String(error);
    }
  })();
  return { child: result.child, outcome: [outcome, parse(JSON.parse(readFileSync(path, 'utf-8'))).count] };
};

test("a live holder's lease is never taken, however long it holds it, so the waiter gives up and nothing is lost", () => {
  const path = fileIn('live-holder');
  const { child, outcome } = competeWhileHolding(path, new Date(Date.now() - 60_000));
  expect(child, 'the waiter gave up').toBe(1);
  expect(outcome).toEqual(['published', 10]);
}, 20_000);

test('a holder whose lease was taken past the ceiling throws instead of writing over its replacement', () => {
  const path = fileIn('ceiling');
  const { child, outcome } = competeWhileHolding(path, new Date(0));
  expect(child, 'the replacement committed').toBe(0);
  expect(outcome).toEqual([expect.stringContaining('was left as it was'), 1]);
}, 20_000);

test('a live lease that never frees makes the update give up with a clear error, not hang', () => {
  const path = fileIn('busy');
  writeFileSync(path, JSON.stringify({ items: ['kept'] }));
  writeFileSync(`${path}.lock`, 'another-process');
  const started = Date.now();
  expect(() => append(path, 'lost')).toThrow(`${path} is busy`);
  expect(Date.now() - started).toBeLessThan(4_000);
  expect(parseItems(JSON.parse(readFileSync(path, 'utf-8'))).items).toEqual(['kept']);
  expect(readFileSync(`${path}.lock`, 'utf-8')).toBe('another-process');
});

test('a file that will not parse is left alone and the update throws', () => {
  const path = fileIn('broken');
  writeFileSync(path, '{"items": [');
  expect(() => append(path, 'one')).toThrow('is not valid JSON');
  expect(readFileSync(path, 'utf-8')).toBe('{"items": [');
  expect(existsSync(`${path}.lock`)).toBe(false);
});

test('a missing file updates from the empty value, and an update that changes nothing leaves the file as it was', () => {
  const path = fileIn('missing');
  expect(append(path, 'first').items).toEqual(['first']);
  writeFileSync(path, '{"items":["first"]}');
  updateJson(path, parseItems, (current) => ({ next: current, result: undefined }));
  expect(readFileSync(path, 'utf-8')).toBe('{"items":["first"]}');
});

test('an update that changes nothing leaves a file its parser normalises untouched, byte for byte', () => {
  const path = fileIn('normalised');
  const raw = '{ "items": ["kept", 7], "addedLater": { "by": "a newer writer" } }\n';
  writeFileSync(path, raw);
  updateJson(path, parseItems, (current) => ({ next: current, result: undefined }));
  expect(readFileSync(path, 'utf-8')).toBe(raw);
});
