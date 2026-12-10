import { TIMEZONE } from '@/config';
import { durationMinutes, ON_HEARTBEAT } from '@/responsibilities/schema';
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
  if (intervalMinutes(schedule) !== null || schedule.trim() === ON_HEARTBEAT) {
    return null;
  }
  try {
    cronOf(schedule, timeZone);
    return null;
  } catch (error) {
    return `schedule: ${error instanceof Error ? error.message : String(error)}`;
  }
};

/** The moments a schedule counts from: its last run, and when it was first armed (a cron job that has never run). */
export interface ScheduleAnchor {
  readonly lastRunAt?: string;
  readonly armedAt?: string;
}

/**
 * When a responsibility is next due. Counted from its last run, so a time the Mac slept through is already due on
 * wake, and running then moves it to the next one after now: one catch-up, never a backlog. One that has never run is
 * due at once for `every <duration>`, and at its first scheduled time after it was armed for a cron schedule.
 */
export const nextDue = (schedule: string, { lastRunAt, armedAt }: ScheduleAnchor, now: Date, timeZone: string = TIMEZONE): Date | null => {
  // The heartbeat runs these on its wake; the due clock never does.
  if (schedule.trim() === ON_HEARTBEAT) {
    return null;
  }
  const interval = intervalMinutes(schedule);
  if (interval !== null) {
    return lastRunAt ? new Date(Date.parse(lastRunAt) + interval * 60_000) : now;
  }
  const from = lastRunAt ?? armedAt;
  try {
    return cronOf(schedule, timeZone).nextRun(from ? new Date(from) : now);
  } catch {
    return null;
  }
};
