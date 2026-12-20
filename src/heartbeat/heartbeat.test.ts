import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import { SyncKind, takeSyncLock } from '@/shared/sync-lock';
import { runHeartbeatCommand } from './command';
import { refreshNow } from './refresh';
import { lastRefreshed, refreshReason } from './rules';
import { refreshTask } from './tick';
import { readRunner } from './view';

const NOW = new Date('2026-11-20T10:00:00+08:00');

const quietlyAsync = async (run: () => number | Promise<number>): Promise<{ result: number; lines: string[] }> => {
  const said = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const result = await run();
    return { result, lines: said.mock.calls.map(([line]) => String(line)) };
  } finally {
    said.mockRestore();
  }
};

test('a refresh is due six hours after the later of the last sync and the last refresh, and at once when neither ran', () => {
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();
  expect(lastRefreshed(hoursAgo(9), hoursAgo(2))).toBe(hoursAgo(2));
  expect(lastRefreshed(hoursAgo(1), undefined)).toBe(hoursAgo(1));
  expect(lastRefreshed(undefined, undefined)).toBe('');
});

test('a refresh comes early for a capture, feedback or a few sessions, at most hourly; else six hours on; never with nothing to compile', () => {
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString();
  const none = { sessions: 0, feedback: 0, inbox: 0 };
  expect(refreshReason('', NOW, none)).toBe('');
  expect(refreshReason('', NOW, { ...none, sessions: 1 })).toBe('never refreshed');
  expect(refreshReason(hoursAgo(2), NOW, { ...none, inbox: 2 })).toBe('2 inbox captures');
  expect(refreshReason(hoursAgo(0.5), NOW, { ...none, inbox: 2 })).toBe('');
  expect(refreshReason(hoursAgo(2), NOW, { ...none, feedback: 1 })).toBe('new feedback');
  expect(refreshReason(hoursAgo(2), NOW, { ...none, sessions: 3 })).toBe('3 sessions');
  expect(refreshReason(hoursAgo(2), NOW, { ...none, sessions: 2 })).toBe('');
  expect(refreshReason(hoursAgo(5.99), NOW, { ...none, sessions: 1 })).toBe('');
  expect(refreshReason(hoursAgo(6), NOW, { ...none, sessions: 1 })).toBe('6h since the last refresh');
});

test('status --json prints a valid view, built now', async () => {
  const { result, lines } = await quietlyAsync(() => runHeartbeatCommand('status', ['--json']));
  expect(result).toBe(0);
  const view = JSON.parse(lines[0] ?? '');
  expect(Object.keys(view).toSorted()).toEqual(['inbox', 'jobs', 'next', 'recent', 'revision', 'runner', 'running', 'tickedAt', 'today', 'v', 'waiting']);
  expect(view.v).toBe(1);
  expect(Object.keys(view.jobs).toSorted()).toEqual(['needs-you', 'off', 'on']);
  expect(Object.keys(view.today).toSorted()).toEqual(['cap', 'notes', 'refreshedAt', 'runs']);
});

test('a refresh is due for an inbox capture, whatever else runs: the tick weighs a running sync', async () => {
  const cadence = existsSync(FILES.CADENCE) ? readFileSync(FILES.CADENCE, 'utf-8') : null;
  rmSync(FILES.CADENCE, { force: true });
  const capture = resolve(FOLDERS.KNOWLEDGE, 'raw', 'inbox', 'heartbeat-test-capture.md');
  mkdirSync(dirname(capture), { recursive: true });
  writeFileSync(capture, '# A thought worth keeping\n');
  try {
    expect(takeSyncLock(SyncKind.Sync).taken).toBe(true);
    expect((await refreshNow(new Date())).why).toBe('1 inbox capture');
  } finally {
    rmSync(capture, { force: true });
    rmSync(FILES.SYNC_LOCK, { force: true });
    if (cadence !== null) {
      writeFileSync(FILES.CADENCE, cadence);
    }
  }
});

test('proposals and notes know nothing of the heartbeat', () => {
  const offenders = ['proposals', 'notes'].flatMap((domain) => {
    const dir = resolve(import.meta.dir, '..', domain);
    return readdirSync(dir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .filter((name) => readFileSync(resolve(dir, name), 'utf-8').includes("from '@/heartbeat/"))
      .map((name) => `${domain}/${name}`);
  });
  expect(offenders).toEqual([]);
});

test("a notes file that won't parse never stops the status: it reads, counting no notes", async () => {
  mkdirSync(dirname(FILES.NOTES), { recursive: true });
  writeFileSync(FILES.NOTES, '{"notes": [');
  try {
    const { result, lines } = await quietlyAsync(() => runHeartbeatCommand('status', ['--json']));
    expect(result).toBe(0);
    expect(JSON.parse(lines[0] ?? '').today.notes.sent).toBe(0);
  } finally {
    rmSync(FILES.NOTES, { force: true });
  }
});

test('the CLI reads the runner lock as its mod does: one with no token is no runner, and a place it cannot read is left out', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'runner-lock-'));
  const path = resolve(dir, 'runner.json');
  const lock = { token: 'tok', session: 's-1', title: 'Ada · s-1', since: NOW.toISOString(), beatAt: NOW.toISOString(), every: 55 };
  try {
    writeFileSync(path, JSON.stringify({ ...lock, place: { adapter: 'cmux', surfaceId: 'surface-1' } }));
    expect(readRunner(path)).toEqual(lock);
    writeFileSync(path, JSON.stringify({ ...lock, token: '' }));
    expect(readRunner(path)).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refresh's task names the sync skill", () => {
  expect(refreshTask()).toContain(resolve(FOLDERS.ROOT, 'skills', 'sync', 'SKILL.md'));
});
