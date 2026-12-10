import { afterAll, describe, expect, test } from 'bun:test';
import { clearRequest, dropRequest, readDay, readRequests, readState, writeDay, writeState } from '@/responsibilities/ledger';
import { EMPTY_STATE } from '@/responsibilities/rules';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'responsibility-ledger-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('state files', () => {
  test('a responsibility with no file reads as the empty state', () => {
    expect(readState('never-ran', dir)).toEqual(EMPTY_STATE);
  });

  test('round-trips one responsibility without touching another', () => {
    const state = { ...EMPTY_STATE, state: 'waiting' as const, waitingOn: 'CI on #412', runsToday: 1 };
    writeState('my-prs', state, dir);
    expect(readState('my-prs', dir)).toEqual(state);
    expect(readState('reviews', dir)).toEqual(EMPTY_STATE);
  });

  test('a corrupt file reads as the empty state rather than throwing', () => {
    writeFileSync(join(dir, 'corrupt.json'), '{ not json');
    expect(readState('corrupt', dir)).toEqual(EMPTY_STATE);
  });

  test('refuses a name that could leave the folder', () => {
    expect(() => writeState('../escape', EMPTY_STATE, dir)).toThrow('not a responsibility name');
  });
});

describe('day counts', () => {
  test("yesterday's counts read as zero today", () => {
    writeDay({ day: '2026-12-09', runs: 7, notifications: 3 }, dir);
    expect(readDay('2026-12-10', dir)).toEqual({ day: '2026-12-10', runs: 0, notifications: 0 });
    expect(readDay('2026-12-09', dir)).toEqual({ day: '2026-12-09', runs: 7, notifications: 3 });
  });
});

describe('requests', () => {
  test('dropped requests read back oldest first, and clear one at a time', () => {
    const requests = mkdtempSync(join(tmpdir(), 'responsibility-requests-'));
    dropRequest('my-prs', 'pause', '2026-12-10T09:05:00+08:00', requests);
    dropRequest('reviews', 'run', '2026-12-10T09:01:00+08:00', requests);
    const pending = readRequests(requests);
    expect(pending.map(({ name, verb }) => `${name}.${verb}`)).toEqual(['reviews.run', 'my-prs.pause']);
    clearRequest(pending[0] ?? pending[1]);
    expect(readRequests(requests).map(({ name }) => name)).toEqual(['my-prs']);
    rmSync(requests, { recursive: true, force: true });
  });

  test('a foreign or malformed file in the folder is left out', () => {
    const requests = mkdtempSync(join(tmpdir(), 'responsibility-requests-'));
    mkdirSync(join(requests, 'requests'), { recursive: true });
    writeFileSync(join(requests, 'requests', 'note.json'), '{"name":"../x","verb":"run","at":"now"}');
    writeFileSync(join(requests, 'requests', 'junk.json'), 'nope');
    expect(readRequests(requests)).toEqual([]);
    rmSync(requests, { recursive: true, force: true });
  });
});
