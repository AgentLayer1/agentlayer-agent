import { describe, expect, test } from 'bun:test';
import { isTooLate, nextDue } from '@/responsibilities/schedule';

const KL = 'Asia/Kuala_Lumpur';
const NY = 'America/New_York';
const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

describe('nextDue', () => {
  test('weekdays at 09:00 in the home zone, asked on a Friday after nine, is Monday at nine', () => {
    expect(iso(nextDue('0 9 * * 1-5', {}, new Date('2026-12-11T02:00:00Z'), KL))).toBe('2026-12-14T01:00:00.000Z');
  });

  test('keeps the wall-clock time across both daylight-saving changes', () => {
    expect(iso(nextDue('0 9 * * *', {}, new Date('2027-03-13T15:00:00Z'), NY))).toBe('2027-03-14T13:00:00.000Z');
    expect(iso(nextDue('0 9 * * *', {}, new Date('2027-11-06T14:00:00Z'), NY))).toBe('2027-11-07T14:00:00.000Z');
  });

  test('every <duration> counts from the last run, and is due at once before the first', () => {
    const now = new Date('2026-12-10T05:00:00Z');
    expect(iso(nextDue('every 2h', {}, now, KL))).toBe(now.toISOString());
    expect(iso(nextDue('every 2h', { lastRunAt: '2026-12-10T04:00:00Z' }, now, KL))).toBe('2026-12-10T06:00:00.000Z');
  });
});

describe('when a cron job comes due', () => {
  const due = (schedule: string, anchor: Parameters<typeof nextDue>[1], now: Date): boolean =>
    (nextDue(schedule, anchor, now, KL)?.getTime() ?? Infinity) <= now.getTime();

  test('one that has never run comes due at its first time after it was armed, not always tomorrow', () => {
    const armedAt = '2026-12-10T00:30:00Z';
    expect(due('0 9 * * *', { armedAt }, new Date('2026-12-10T00:59:00Z'))).toBe(false);
    expect(due('0 9 * * *', { armedAt }, new Date('2026-12-10T01:00:00Z'))).toBe(true);
  });

  test('a time slept through is due on wake, once: after running, the next is after now', () => {
    const wake = new Date('2026-12-10T05:00:00Z');
    expect(due('0 9 * * *', { lastRunAt: '2026-12-08T01:00:00Z' }, wake)).toBe(true);
    expect(due('0 9 * * *', { lastRunAt: wake.toISOString() }, wake)).toBe(false);
    expect(iso(nextDue('0 9 * * *', { lastRunAt: wake.toISOString() }, wake, KL))).toBe('2026-12-11T01:00:00.000Z');
  });

  test('a turn passed over counts as one, whichever of it and the last run came later', () => {
    const passedAt = '2026-12-10T01:00:00Z';
    const now = new Date('2026-12-10T05:00:00Z');
    expect(iso(nextDue('0 9 * * *', { passedAt }, now, KL))).toBe('2026-12-11T01:00:00.000Z');
    expect(iso(nextDue('0 9 * * *', { passedAt, lastRunAt: '2026-12-07T01:00:00Z' }, now, KL))).toBe('2026-12-11T01:00:00.000Z');
    expect(iso(nextDue('every 2h', { passedAt, lastRunAt: '2026-12-10T04:00:00Z' }, now, KL))).toBe('2026-12-10T06:00:00.000Z');
  });

  test('a missed time runs only within its catch-up, counted from the time itself', () => {
    const lastRunAt = '2026-12-07T01:00:00Z';
    const anchor = { lastRunAt, catchUpMinutes: 11 * 60 };
    const lastMinute = new Date('2026-12-10T11:59:00Z');
    const tooLate = new Date('2026-12-10T12:01:00Z');
    expect(iso(nextDue('0 9 * * *', anchor, lastMinute, KL)), "today's time, not the first one missed").toBe('2026-12-10T01:00:00.000Z');
    expect(iso(nextDue('0 9 * * *', anchor, tooLate, KL))).toBe('2026-12-11T01:00:00.000Z');
    expect(due('0 9 * * *', { lastRunAt }, tooLate), 'without one, however late').toBe(true);
    expect([lastMinute, tooLate].map((now) => isTooLate('0 9 * * *', 11 * 60, now, KL))).toEqual([false, true]);
    expect(isTooLate('0 9 * * *', undefined, tooLate, KL)).toBe(false);
  });

  test('one just armed has missed nothing, whatever its catch-up', () => {
    const now = new Date('2026-12-10T05:00:00Z');
    expect(due('0 9 * * *', { armedAt: now.toISOString(), catchUpMinutes: 11 * 60 }, now)).toBe(false);
  });

  test('not due before its time', () => {
    expect(due('0 9 * * *', { lastRunAt: '2026-12-10T01:00:00Z' }, new Date('2026-12-10T05:00:00Z'))).toBe(false);
  });
});
