import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endLive, readLive, writeLive } from '@/live/live';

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

  test('a working session silent ten minutes reads as stopped; an idle one stays; a day-old file is removed', () => {
    const dir = join(base, 'stale');
    writeLive('codex', 'w', 'working', at(0), dir);
    writeLive('claude', 'i', 'idle', at(0), dir);
    expect(readLive(at(11), dir).map((session) => session.sessionId)).toEqual(['i']);
    expect(readLive(at(25 * 60), dir)).toEqual([]);
    expect(existsSync(join(dir, 'claude-i.json'))).toBe(false);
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
});
