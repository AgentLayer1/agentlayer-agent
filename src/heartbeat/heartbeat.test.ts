import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import { SyncKind, takeSyncLock } from '@/shared/sync-lock';
import { refreshTask } from './brief';
import { runHeartbeatCommand } from './command';
import { refreshNow } from './refresh';
import { parseHeartbeat, readHeartbeat, type Heartbeat } from './ledger';
import { lastRefreshed, parseEvery, refreshReason, released } from './rules';
import { syncCard } from './tidy';

const NOW = new Date('2026-11-20T10:00:00+08:00');

const quietly = <T>(run: () => T): { result: T; lines: string[] } => {
  const said = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const result = run();
    return { result, lines: said.mock.calls.map(([line]) => String(line)) };
  } finally {
    said.mockRestore();
  }
};

const quietlyAsync = async (run: () => number | Promise<number>): Promise<{ result: number; lines: string[] }> => {
  const said = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const result = await run();
    return { result, lines: said.mock.calls.map(([line]) => String(line)) };
  } finally {
    said.mockRestore();
  }
};

test('intervals read as minutes, within 5 minutes and a day', () => {
  expect(['15m', '15 mins', '1h', '2 hours', '90 minutes'].map(parseEvery)).toEqual([15, 15, 60, 120, 90]);
  expect(parseEvery('2m')).toBeInstanceOf(Error);
  expect(parseEvery('25h')).toBeInstanceOf(Error);
  expect(parseEvery('soon')).toBeInstanceOf(Error);
});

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

test('the full-sync card comes once the last sync is three days old, never before', () => {
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
  expect(syncCard(daysAgo(2.9), NOW)).toBeNull();
  expect(syncCard(daysAgo(3), NOW)).toMatchObject({ source: 'sync', trigger: 'The last full sync ran 3 days ago' });
  expect(syncCard('', NOW)?.trigger).toBe('No full sync has run yet');
});

test('a heartbeat read back keeps the places it can use, and an exiting one releases only the claim it still holds', () => {
  const beat = parseHeartbeat({
    owner: 's-1',
    everyMinutes: 55,
    places: [{ adapter: 'cmux', surfaceId: 'a', workspaceId: 'b' }, 7]
  });
  expect(beat).toEqual({
    owner: 's-1',
    everyMinutes: 55,
    places: [{ adapter: 'cmux', surfaceId: 'a', workspaceId: 'b' }]
  });
  expect(parseHeartbeat('nonsense')).toBeNull();
  expect(released(beat, 's-1')).toBeNull();
  expect(released(beat, 's-2')).toBe(beat);
});

test('binding a new owner says it replaced the one before; rebinding the same owner, or one released, does not', () => {
  rmSync(FILES.HEARTBEAT, { force: true });
  try {
    const { lines } = quietly(() => {
      runHeartbeatCommand('bind', ['--owner=first']);
      runHeartbeatCommand('bind', ['--owner=first', '--every=15m']);
      runHeartbeatCommand('bind', ['--owner=second']);
      runHeartbeatCommand('release', ['--owner=first']);
      expect(readHeartbeat()?.owner, 'first no longer holds it').toBe('second');
      runHeartbeatCommand('release', ['--owner=second']);
      expect(readHeartbeat(), 'released, the file is gone').toBeNull();
      runHeartbeatCommand('bind', ['--owner=third']);
    });
    expect(lines.map((line) => line.includes('replaced an earlier heartbeat'))).toEqual([false, false, true, false]);
    expect(readHeartbeat()?.owner).toBe('third');
    quietly(() => runHeartbeatCommand('off', []));
    expect(readHeartbeat()).toBeNull();
  } finally {
    rmSync(FILES.HEARTBEAT, { force: true });
  }
});

test('status --json prints a valid view, built now', async () => {
  const { result, lines } = await quietlyAsync(() => runHeartbeatCommand('status', ['--json']));
  expect(result).toBe(0);
  const view = JSON.parse(lines[0] ?? '');
  expect(Object.keys(view).toSorted()).toEqual(['inbox', 'jobs', 'next', 'recent', 'runner', 'running', 'tickedAt', 'today', 'v', 'waiting']);
  expect(view.v).toBe(1);
  expect(Object.keys(view.jobs).toSorted()).toEqual(['needs-you', 'off', 'on']);
  expect(Object.keys(view.today).toSorted()).toEqual(['cap', 'notes', 'refreshedAt', 'runs']);
});

test('no refresh is due while a sync or a refresh runs in another session, and one is due again once it ends', async () => {
  const cadence = existsSync(FILES.CADENCE) ? readFileSync(FILES.CADENCE, 'utf-8') : null;
  rmSync(FILES.CADENCE, { force: true });
  // Something to compile, or no refresh is ever due.
  const capture = resolve(FOLDERS.KNOWLEDGE, 'raw', 'inbox', 'heartbeat-test-capture.md');
  mkdirSync(dirname(capture), { recursive: true });
  writeFileSync(capture, '# A thought worth keeping\n');
  const due = async (): Promise<boolean> => (await refreshNow(new Date())).why !== '';
  try {
    expect(takeSyncLock(SyncKind.Sync).taken).toBe(true);
    expect(await due()).toBe(false);
    rmSync(FILES.SYNC_LOCK, { force: true });
    expect(await due()).toBe(true);
  } finally {
    rmSync(capture, { force: true });
    rmSync(FILES.SYNC_LOCK, { force: true });
    if (cadence !== null) {
      writeFileSync(FILES.CADENCE, cadence);
    }
  }
});

test("a heartbeat file that won't parse is never written over", () => {
  mkdirSync(dirname(FILES.HEARTBEAT), { recursive: true });
  writeFileSync(FILES.HEARTBEAT, '{"owner": ');
  try {
    expect(() => quietly(() => runHeartbeatCommand('bind', ['--owner=t']))).toThrow('is not valid JSON');
    expect(readFileSync(FILES.HEARTBEAT, 'utf-8')).toBe('{"owner": ');
  } finally {
    rmSync(FILES.HEARTBEAT, { force: true });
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

test("a 1.0.9 home's heartbeat, kept in proposals.json, moves into its own file on the first read", () => {
  rmSync(FILES.HEARTBEAT, { force: true });
  mkdirSync(dirname(FILES.PROPOSALS), { recursive: true });
  const beat: Heartbeat = {
    owner: 'old@1',
    everyMinutes: 55,
    places: [{ adapter: 'cmux', surfaceId: 's', workspaceId: 'w' }]
  };
  writeFileSync(FILES.PROPOSALS, JSON.stringify({ heartbeat: beat, proposals: [] }));
  try {
    expect(readHeartbeat()).toEqual(beat);
    expect(JSON.parse(readFileSync(FILES.HEARTBEAT, 'utf-8')), 'now in its own file').toEqual(beat);
    expect(Object.keys(JSON.parse(readFileSync(FILES.PROPOSALS, 'utf-8'))), 'and gone from the proposals').toEqual([
      'proposals'
    ]);
    quietly(() => runHeartbeatCommand('off', []));
    expect(readHeartbeat(), 'off stays off').toBeNull();
  } finally {
    rmSync(FILES.HEARTBEAT, { force: true });
    rmSync(FILES.PROPOSALS, { force: true });
  }
});

test("a notes file that won't parse never stops the status: it reads, counting no notes", async () => {
  rmSync(FILES.HEARTBEAT, { force: true });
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

test("a refresh's task names the sync skill", () => {
  expect(refreshTask()).toContain(resolve(FOLDERS.ROOT, 'skills', 'sync', 'SKILL.md'));
});
