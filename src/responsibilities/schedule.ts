import { TIMEZONE } from '@/config';
import { everyMinutes, ON_HEARTBEAT } from '@/responsibilities/schema';
import { Cron } from 'croner';

// `paused` keeps croner from arming a timer: the kernel's own clock decides when to run, croner only does the maths.
const cronOf = (schedule: string, timeZone: string): Cron => new Cron(schedule.trim(), { timezone: timeZone, paused: true });

/**
 * The moments a schedule counts from: its last run or the last turn it was passed over, and when it was first armed (a
 * cron job that has never run). `catchUpMinutes` is how late a cron time may still run; without it, however late.
 */
export interface ScheduleAnchor {
  readonly lastRunAt?: string;
  readonly passedAt?: string;
  readonly armedAt?: string;
  readonly catchUpMinutes?: number;
}

const later = (first: string | undefined, second: string | undefined): string | undefined =>
  first && second ? (Date.parse(first) > Date.parse(second) ? first : second) : (first ?? second);

/**
 * When a responsibility is next due. Counted from its last run, so a time the Mac slept through is already due on
 * wake, and running then moves it to the next one after now: one catch-up, never a backlog. One that has never run is
 * due at once for `every <duration>`, and at its first scheduled time after it was armed for a cron schedule.
 */
export const nextDue = (
  schedule: string,
  { lastRunAt, passedAt, armedAt, catchUpMinutes }: ScheduleAnchor,
  now: Date,
  timeZone: string = TIMEZONE
): Date | null => {
  // The heartbeat runs these on its wake; the due clock never does.
  if (schedule.trim() === ON_HEARTBEAT) {
    return null;
  }
  const last = later(lastRunAt, passedAt);
  const interval = everyMinutes(schedule);
  if (interval !== null) {
    return last ? new Date(Date.parse(last) + interval * 60_000) : now;
  }
  const from = last ?? armedAt;
  const oldest = catchUpMinutes === undefined ? undefined : new Date(now.getTime() - catchUpMinutes * 60_000).toISOString();
  try {
    return cronOf(schedule, timeZone).nextRun(from ? new Date(later(from, oldest) ?? from) : now);
  } catch {
    return null;
  }
};

/** Whether every time a schedule has had is now too late to run, by its `catchUpMinutes`. */
export const isTooLate = (schedule: string, catchUpMinutes: number | undefined, now: Date, timeZone: string = TIMEZONE): boolean => {
  if (catchUpMinutes === undefined) {
    return false;
  }
  const latest = nextDue(schedule, { armedAt: new Date(0).toISOString(), catchUpMinutes }, now, timeZone);
  return latest !== null && latest > now;
};
