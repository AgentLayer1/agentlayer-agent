import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import { endLive, mayBeOpen, promptState, readLive, writeLive } from '@/live/live';

const base = mkdtempSync(join(tmpdir(), 'live-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const at = (minutes: number): Date => new Date(Date.parse('2026-12-10T09:00:00Z') + minutes * 60_000);

describe('live sessions', () => {
  test("a state's since moves only when it changes; every write is a beat", () => {
    const dir = join(base, 'since');
    writeLive('claude', 'a1', 'working', at(0), dir);
    writeLive('claude', 'a1', 'working', at(4), dir);
    expect(readLive(at(5), dir)).toEqual([
      { host: 'claude', sessionId: 'a1', state: 'working', since: at(0).toISOString(), beat: at(4).toISOString() }
    ]);
    writeLive('claude', 'a1', 'needs-permission', at(6), dir);
    expect(readLive(at(6), dir)[0]?.since).toBe(at(6).toISOString());
  });

  test('a working session silent ten minutes reads as stopped; an idle one stays for a day, and its file for four', () => {
    const dir = join(base, 'stale');
    writeLive('codex', 'w', 'working', at(0), dir);
    writeLive('claude', 'i', 'idle', at(0), dir);
    expect(readLive(at(11), dir).map((session) => session.sessionId)).toEqual(['i']);
    expect(readLive(at(25 * 60), dir)).toEqual([]);
    expect(existsSync(join(dir, 'claude-i.json'))).toBe(true);
    expect(readLive(at(97 * 60), dir)).toEqual([]);
    expect(existsSync(join(dir, 'claude-i.json'))).toBe(false);
  });

  test('a session may be open until it says it ended, a day of silence or not', () => {
    const dir = join(base, 'open');
    writeLive('claude', 'o', 'idle', at(0), dir);
    readLive(at(50 * 60), dir);
    expect(mayBeOpen('claude', 'o', dir)).toBe(true);
    endLive('claude', 'o', dir);
    expect(mayBeOpen('claude', 'o', dir)).toBe(false);
  });

  test("a session's end removes its file, and a broken file is removed when read", () => {
    const dir = join(base, 'end');
    writeLive('claude', 'e', 'idle', at(0), dir);
    writeFileSync(join(dir, 'claude-broken.json'), '{');
    endLive('claude', 'e', dir);
    expect(readLive(at(1), dir)).toEqual([]);
    expect(existsSync(join(dir, 'claude-broken.json'))).toBe(false);
  });

  test("a session id never leaves the folder", () => {
    const dir = join(base, 'names');
    writeLive('claude', '../../escape', 'idle', at(0), dir);
    expect(existsSync(join(dir, 'claude-.._.._escape.json'))).toBe(true);
  });

  test("1.3's reader, pointed at the whole live folder as a session left open across the upgrade does, leaves the heartbeat's files", () => {
    const live = join(base, 'old-scan');
    const files = [FILES.RUNNER, FILES.RUNS].map((path) => join(live, relative(dirname(FOLDERS.LIVE_STATE), path)));
    files.forEach((path) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '{"token":"tok"}');
    });
    readLive(at(0), live);
    expect(files.map((path) => existsSync(path))).toEqual([true, true]);
  });

  test('an approval prompt waits on a permission while it shows, then hands back to working or idle', () => {
    expect(promptState(true, 'working', false)).toBe('needs-permission');
    expect(promptState(true, undefined, false)).toBe('needs-permission');
    expect(promptState(true, 'needs-permission', false)).toBeNull();
    expect(promptState(false, 'needs-permission', false)).toBe('working');
    expect(promptState(false, 'needs-permission', true)).toBe('idle');
    expect(promptState(false, 'working', true)).toBeNull();
    expect(promptState(false, 'idle', false)).toBeNull();
    expect(promptState(false, undefined, false)).toBeNull();
  });
});

