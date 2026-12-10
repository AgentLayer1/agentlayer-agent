import { isoMs } from '@/shared/date';
import type { Heartbeat } from './ledger';

/**
 * The heartbeat's interval when none is set: inside the prompt cache's hour, so a wake reads the cache.
 */
export const DEFAULT_EVERY_MINUTES = 55;
/**
 * How long the brain may go without a sync or a refresh before the heartbeat refreshes it.
 */
const REFRESH_EVERY_HOURS = 6;
const EVERY_RANGE = { min: 5, max: 24 * 60 } as const;

const DURATION = /^(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/i;

/**
 * Minutes from `15m`, `15 mins`, `1h` or `90 minutes`, within 5 minutes and a day; an error saying why otherwise.
 */
export const parseEvery = (text: string): number | Error => {
  const match = DURATION.exec(text.trim());
  if (!match) {
    return new Error(`"${text}" isn't a duration like 15m, 15 mins, 1h or 90 minutes.`);
  }
  const amount = Number(match[1]);
  const minutes = /^h/i.test(match[2] ?? '') ? amount * 60 : amount;
  return minutes < EVERY_RANGE.min || minutes > EVERY_RANGE.max
    ? new Error(`Pick an interval between ${EVERY_RANGE.min} minutes and 24 hours.`)
    : minutes;
};

/**
 * The later of the last full sync and the last brain refresh, as an ISO time; '' when neither ever ran.
 */
export const lastRefreshed = (syncedAt = '', refreshedAt = ''): string =>
  isoMs(syncedAt) >= isoMs(refreshedAt) ? syncedAt : refreshedAt;

/** What waits to be compiled into the brain, as `compile status` counts it. */
export interface Backlog {
  readonly sessions: number;
  readonly feedback: number;
  readonly inbox: number;
}

// A refresh comes early, at most once an hour, for what the operator asked to keep or a few sessions' worth of work.
const SOONEST_MINUTES = 60;
const SESSIONS_WORTH_IT = 3;

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * Why the heartbeat should refresh the brain now, or '' when it shouldn't: something captured to the inbox, feedback
 * written or a few sessions to absorb once an hour has passed, else anything at all to compile once
 * `REFRESH_EVERY_HOURS` have passed since the last sync or refresh. Nothing to compile is never a reason.
 */
export const refreshReason = (lastAt: string, now: Date, backlog: Backlog): string => {
  if (backlog.sessions + backlog.feedback + backlog.inbox === 0) {
    return '';
  }
  const minutes = lastAt ? (now.getTime() - isoMs(lastAt)) / 60_000 : Infinity;
  if (minutes < SOONEST_MINUTES) {
    return '';
  }
  if (backlog.inbox > 0) {
    return plural(backlog.inbox, 'inbox capture', 'inbox captures');
  }
  if (backlog.feedback > 0) {
    return 'new feedback';
  }
  if (backlog.sessions >= SESSIONS_WORTH_IT) {
    return plural(backlog.sessions, 'session', 'sessions');
  }
  return minutes >= REFRESH_EVERY_HOURS * 60 ? (lastAt ? `${REFRESH_EVERY_HOURS}h since the last refresh` : 'never refreshed') : '';
};

/**
 * The heartbeat once `owner` leaves: none while it still holds it, so a session that exits never clears a newer one.
 */
export const released = (beat: Heartbeat | null, owner: string): Heartbeat | null =>
  beat?.owner === owner ? null : beat;
