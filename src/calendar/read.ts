import { FILES, FOLDERS, TIMEZONE } from '@/config';
import { shiftDate, todayDate } from '@/shared/date';
import { isInside, resolvedPath } from '@/shared/paths';
import { readable } from '@/shared/readable';
import { readText } from '@/shared/text';
import { existsSync, lstatSync } from 'node:fs';
import { z } from 'zod';

const VERSION = 1;
// Thirty busy days come to a few dozen kilobytes. Each session start reads this, so its size is what bounds the wait.
const MAX_BYTES = 256 * 1024;
const MAX_NAME = 120;

// The app cleans these too, but the agent can write this file, so nothing in it is taken as the app's word.
const name = z
  .string()
  .transform((text) => [...text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()].slice(0, MAX_NAME).join(''));
const moment = z.iso.datetime({ offset: true }).transform((iso) => Date.parse(iso));

const FILE = z.object({
  updatedAt: moment,
  from: z.iso.date(),
  to: z.iso.date(),
  timeZone: z.string(),
  pendingInvitations: z.number().int().nonnegative(),
  events: z.array(
    z.union([
      z.object({ title: name, calendar: name, start: moment, end: moment }),
      z.object({ title: name, calendar: name, day: z.iso.date(), lastDay: z.iso.date().optional() })
    ])
  )
});

export interface CalendarEvent {
  readonly title: string;
  readonly calendar: string;
  /** The first and last day it touches, YYYY-MM-DD in the home's timezone. */
  readonly first: string;
  readonly last: string;
  /** Null for an all-day event. */
  readonly time: { readonly start: number; readonly end: number } | null;
}

export interface Calendar {
  readonly updatedAt: number;
  /** The days it covers. What is on outside them is unknown, not free. */
  readonly from: string;
  readonly to: string;
  readonly pendingInvitations: number;
  readonly events: readonly CalendarEvent[];
}

export type CalendarRead =
  | { readonly state: 'none' }
  | { readonly state: 'newer' }
  | { readonly state: 'unreadable'; readonly problem: string }
  | { readonly state: 'ready'; readonly calendar: Calendar };

// One formatter for every event: `todayDate` makes a new one each time, which a full calendar would feel.
const DAY = new Intl.DateTimeFormat('sv-SE', { timeZone: TIMEZONE });

const eventOf = (event: z.infer<typeof FILE>['events'][number]): CalendarEvent => {
  const { title, calendar } = event;
  if ('day' in event) {
    return { title, calendar, first: event.day, last: event.lastDay ?? event.day, time: null };
  }
  const { start, end } = event;
  // One that ends at midnight doesn't touch the next day.
  return {
    title,
    calendar,
    first: DAY.format(start),
    last: DAY.format(Math.max(start, end - 1)),
    time: { start, end }
  };
};

const inOrder = (a: CalendarEvent, b: CalendarEvent): number =>
  a.first.localeCompare(b.first) || (a.time?.start ?? 0) - (b.time?.start ?? 0) || a.title.localeCompare(b.title);

const calendarOf = ({ updatedAt, from, to, timeZone, pendingInvitations, events }: z.infer<typeof FILE>): Calendar => {
  const written = todayDate(new Date(updatedAt));
  return {
    updatedAt,
    // Written from another zone, its first day here can miss some early hours. They had passed before it was written.
    from: written < from ? written : from,
    // Its last day ends at another hour here, so that day is only partly covered.
    to: timeZone === TIMEZONE ? to : shiftDate(to, -1),
    pendingInvitations,
    events: events.map(eventOf).toSorted(inOrder)
  };
};

/**
 * What the operator shares of their calendar, never throwing: a file that is missing, broken or from a newer app is its
 * own answer, since "no events" would say they're free. A problem never quotes the file.
 */
export const readCalendar = (): CalendarRead => {
  try {
    if (!existsSync(FILES.CALENDAR)) {
      return { state: 'none' };
    }
    const path = readable(FILES.CALENDAR);
    const file = lstatSync(path);
    // The app never leaves a link here nor writes through one out of the home, so either leads to somebody else's file.
    // Reading a pipe would never end.
    if (!file.isFile() || file.size > MAX_BYTES || !isInside(resolvedPath(path), resolvedPath(FOLDERS.HOME))) {
      return { state: 'unreadable', problem: 'it is no calendar file, or far too large to be one' };
    }
    const raw: unknown = JSON.parse(readText(path));
    const version = z.object({ v: z.number() }).safeParse(raw).data?.v;
    if (version !== undefined && version > VERSION) {
      return { state: 'newer' };
    }
    const parsed = FILE.safeParse(raw);
    return version === VERSION && parsed.success
      ? { state: 'ready', calendar: calendarOf(parsed.data) }
      : { state: 'unreadable', problem: "the file isn't in a shape the plugin knows" };
  } catch (error) {
    // A parser's own message can quote the file.
    const problem = error instanceof SyntaxError ? "the file isn't valid JSON" : String(error);
    return { state: 'unreadable', problem };
  }
};

/** Why a file that is there says nothing, for the log. */
export const problemOf = (read: Extract<CalendarRead, { readonly state: 'newer' | 'unreadable' }>): string =>
  read.state === 'newer' ? 'a newer Oppi wrote the file' : read.problem;
