import { afterAll, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import { readInbox } from '@/heartbeat/inbox';
import { runResponsibilityCommand } from '@/responsibilities/command';
import { jobOf, readBook } from '@/responsibilities/ledger';
import { HOME_MARKER_FILES, RUNTIME_DIR, pluginName } from '@/shared/naming';

const preload = process.env.AGENT_HOME;
const home = mkdtempSync(join(tmpdir(), 'responsibility-command-'));
afterAll(() => {
  process.env.AGENT_HOME = preload;
  rmSync(home, { recursive: true, force: true });
});

const JOB = [
  '---',
  'title: Ada’s reviews',
  'owns: Every review Ada asks for gets a first pass',
  'status: active',
  'schedule: "0 9 1 1 *"',
  'review: 2099-01-10',
  'done-when: each request has a pass',
  '---',
  'Read each review request and leave a first pass.',
  ''
].join('\n');

const quietly = async (command: string, args: readonly string[]): Promise<{ code: number; lines: string[] }> => {
  const said = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const code = await runResponsibilityCommand(command, args);
    return { code, lines: said.mock.calls.map(([line]) => String(line)) };
  } finally {
    said.mockRestore();
  }
};

test('Run now puts a run event in the inbox; the due path then starts the job and spends the event', async () => {
  process.env.AGENT_HOME = home;
  mkdirSync(join(home, RUNTIME_DIR), { recursive: true });
  writeFileSync(join(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), JSON.stringify({ plugin: pluginName() }));
  mkdirSync(FOLDERS.HOME_RESPONSIBILITIES, { recursive: true });
  writeFileSync(join(FOLDERS.HOME_RESPONSIBILITIES, 'ada-reviews.md'), JOB);
  mkdirSync(FOLDERS.CACHE, { recursive: true });
  writeFileSync(FILES.RESPONSIBILITY_ROOTS, JSON.stringify({ at: Date.now(), plugins: [] }));

  expect((await quietly('run', ['ada-reviews'])).code).toBe(0);
  const [asked] = readInbox({ limit: 10 });
  expect(asked?.event).toMatchObject({ v: 1, kind: 'run', source: 'cli', job: 'ada-reviews' });

  const due = await quietly('due', []);
  expect(JSON.parse(due.lines[0] ?? '{}').due).toEqual([{ name: 'ada-reviews' }]);
  expect(readInbox({ limit: 10 })).toHaveLength(1);

  expect((await quietly('started', ['ada-reviews'])).code).toBe(0);
  expect(jobOf(readBook(), 'ada-reviews').state).toBe('running');
  expect(readInbox({ limit: 10 })).toEqual([]);
  expect(JSON.parse((await quietly('due', [])).lines[0] ?? '{}').due).toEqual([]);
});
