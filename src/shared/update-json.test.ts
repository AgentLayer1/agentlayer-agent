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
