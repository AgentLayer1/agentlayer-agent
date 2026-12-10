import { describe, expect, test } from 'bun:test';
import { cronProblem, isDue, nextDue } from '@/responsibilities/schedule';

const KL = 'Asia/Kuala_Lumpur';
const NY = 'America/New_York';
const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

describe('nextDue', () => {
  test('weekdays at 09:00 in the home zone, asked on a Friday after nine, is Monday at nine', () => {
    expect(iso(nextDue('0 9 * * 1-5', undefined, new Date('2026-12-11T02:00:00Z'), KL))).toBe('2026-12-14T01:00:00.000Z');
  });

  test('keeps the wall-clock time across both daylight-saving changes', () => {
    expect(iso(nextDue('0 9 * * *', undefined, new Date('2027-03-13T15:00:00Z'), NY))).toBe('2027-03-14T13:00:00.000Z');
    expect(iso(nextDue('0 9 * * *', undefined, new Date('2027-11-06T14:00:00Z'), NY))).toBe('2027-11-07T14:00:00.000Z');
  });

  test('every <duration> counts from the last run, and is due at once before the first', () => {
    const now = new Date('2026-12-10T05:00:00Z');
    expect(iso(nextDue('every 2h', undefined, now, KL))).toBe(now.toISOString());
    expect(iso(nextDue('every 2h', '2026-12-10T04:00:00Z', now, KL))).toBe('2026-12-10T06:00:00.000Z');
  });
});

describe('isDue', () => {
  test('a time slept through is due on wake, once: after running, the next is after now', () => {
    const lastRun = '2026-12-08T01:00:00Z';
    const wake = new Date('2026-12-10T05:00:00Z');
    expect(isDue('0 9 * * *', lastRun, wake, KL)).toBe(true);
    expect(isDue('0 9 * * *', wake.toISOString(), wake, KL)).toBe(false);
    expect(iso(nextDue('0 9 * * *', wake.toISOString(), wake, KL))).toBe('2026-12-11T01:00:00.000Z');
  });

  test('not due before its time', () => {
    expect(isDue('0 9 * * *', '2026-12-10T01:00:00Z', new Date('2026-12-10T05:00:00Z'), KL)).toBe(false);
  });
});

describe('cronProblem', () => {
  test('passes valid cron and every-durations, and names what croner refuses', () => {
    expect(cronProblem('0 9 * * 1-5', KL)).toBeNull();
    expect(cronProblem('every 2h', KL)).toBeNull();
    expect(cronProblem('61 9 * * *', KL)).toStartWith('schedule:');
  });
});
