import { TIMEZONE } from '@/config';
import { durationMinutes } from '@/responsibilities/schema';
import { Cron } from 'croner';

const EVERY = /^every\s+(\d+\s*[mhd])$/i;

const intervalMinutes = (schedule: string): number | null => {
  const match = EVERY.exec(schedule.trim());
  return match ? durationMinutes(match[1] ?? '') : null;
};

// `paused` keeps croner from arming a timer: the kernel's own clock decides when to run, croner only does the maths.
const cronOf = (schedule: string, timeZone: string): Cron => new Cron(schedule.trim(), { timezone: timeZone, paused: true });

/** Why croner can't read a schedule in `timeZone`, or null. `every <duration>` needs no cron. */
export const cronProblem = (schedule: string, timeZone: string = TIMEZONE): string | null => {
  if (intervalMinutes(schedule) !== null) {
    return null;
  }
  try {
    cronOf(schedule, timeZone);
    return null;
  } catch (error) {
    return `schedule: ${error instanceof Error ? error.message : String(error)}`;
  }
};

/**
 * When a responsibility is next due. Counted from its last run, so a time the Mac slept through is already due on
 * wake, and running then moves it to the next one after now: one catch-up, never a backlog. A responsibility that has
 * never run is due at its first scheduled time after now, or at once for `every <duration>`.
 */
export const nextDue = (
  schedule: string,
  lastRunAt: string | undefined,
  now: Date,
  timeZone: string = TIMEZONE
): Date | null => {
  const interval = intervalMinutes(schedule);
  if (interval !== null) {
    return lastRunAt ? new Date(Date.parse(lastRunAt) + interval * 60_000) : now;
  }
  try {
    return cronOf(schedule, timeZone).nextRun(lastRunAt ? new Date(lastRunAt) : now);
  } catch {
    return null;
  }
};

export const isDue = (schedule: string, lastRunAt: string | undefined, now: Date, timeZone: string = TIMEZONE): boolean => {
  const due = nextDue(schedule, lastRunAt, now, timeZone);
  return due !== null && due.getTime() <= now.getTime();
};
