import { afterAll, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import { readInbox } from '@/heartbeat/inbox';
import { runResponsibilityCommand } from '@/responsibilities/command';
import { readActivity } from '@/shared/activity';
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

const quietly = async (
  command: string,
  args: readonly string[],
  stream: 'log' | 'error' = 'log'
): Promise<{ code: number; lines: string[] }> => {
  const said = spyOn(console, stream).mockImplementation(() => {});
  try {
    const code = await runResponsibilityCommand(command, args);
    return { code, lines: said.mock.calls.map(([line]) => String(line)) };
  } finally {
    said.mockRestore();
  }
};

// A home with the job switched on; upgraded and ticking only when asked.
const homeWith = ({ upgraded, tickedAt }: { upgraded: boolean; tickedAt?: Date }): void => {
  rmSync(home, { recursive: true, force: true });
  process.env.AGENT_HOME = home;
  mkdirSync(join(home, RUNTIME_DIR), { recursive: true });
  writeFileSync(join(home, RUNTIME_DIR, HOME_MARKER_FILES[0]), JSON.stringify({ plugin: pluginName() }));
  mkdirSync(FOLDERS.HOME_RESPONSIBILITIES, { recursive: true });
  writeFileSync(join(FOLDERS.HOME_RESPONSIBILITIES, 'ada-reviews.md'), JOB);
  mkdirSync(dirname(FILES.RESPONSIBILITY_ROOTS), { recursive: true });
  writeFileSync(FILES.RESPONSIBILITY_ROOTS, JSON.stringify({ at: Date.now(), plugins: [] }));
  if (upgraded) {
    mkdirSync(dirname(FILES.LAYOUT), { recursive: true });
    writeFileSync(FILES.LAYOUT, '{"layout":2}\n');
  }
  if (tickedAt) {
    writeFileSync(FILES.HEARTBEAT_VIEW, JSON.stringify({ v: 1, tickedAt: tickedAt.toISOString(), today: {}, jobs: { 'needs-you': [], on: [], off: [] }, running: [], waiting: [], next: [] }));
  }
};

test('Run now puts a run event for the job in the inbox', async () => {
  homeWith({ upgraded: true, tickedAt: new Date() });
  expect((await quietly('run', ['ada-reviews'])).code).toBe(0);
  const [asked] = readInbox({ limit: 10 });
  expect(asked?.event).toMatchObject({ v: 1, kind: 'run', source: 'cli', job: 'ada-reviews' });
});

test('Run now says the job waits for a runner while none is live, and starts at its next tick once one is', async () => {
  homeWith({ upgraded: true, tickedAt: new Date() });
  const waiting = (await quietly('run', ['ada-reviews'])).lines;
  expect(waiting[0]).toStartWith('Run requested · ');
  expect(waiting[0]).toContain('waiting for a runner');
  expect(readActivity()[0], 'the request is recorded for the surface that asked').toMatchObject({ verb: 'run', target: 'ada-reviews', status: 'requested' });
  const beatAt = new Date().toISOString();
  mkdirSync(dirname(FILES.RUNNER), { recursive: true });
  writeFileSync(FILES.RUNNER, JSON.stringify({ token: 'tok', session: 's-1', title: 'Ada · main', since: beatAt, beatAt, every: 55 }));
  const live = (await quietly('run', ['ada-reviews'])).lines;
  expect(live[0]).toStartWith('Run requested · ');
  expect(live[0]).not.toContain('waiting for a runner');
});

test('Run now refuses with no heartbeat ticking, as heartbeat emit does, and queues nothing', async () => {
  homeWith({ upgraded: true });
  const refusal = 'No heartbeat is running; start one with /heartbeat, or add the cron line.';
  expect(await quietly('run', ['ada-reviews'], 'error')).toEqual({ code: 1, lines: [refusal] });
  homeWith({ upgraded: true, tickedAt: new Date(Date.now() - 8 * 60_000) });
  expect(await quietly('run', ['ada-reviews'], 'error')).toEqual({ code: 1, lines: [refusal] });
  expect(readInbox({ limit: 10 })).toEqual([]);
});

test('Run now refuses on a home still on the old layout, saying to upgrade', async () => {
  homeWith({ upgraded: false, tickedAt: new Date() });
  expect(await quietly('run', ['ada-reviews'], 'error')).toEqual({
    code: 1,
    lines: [`This home's state is on the old layout; run /${pluginName()}:upgrade first.`]
  });
  expect(existsSync(FOLDERS.INBOX)).toBe(false);
});
