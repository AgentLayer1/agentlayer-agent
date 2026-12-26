import { TIMEZONE } from '@/config';
import { DAY_MS, shiftDate, todayDate } from '@/shared/date';
import { log } from '@/shared/log';
import { untrusted } from '@/shared/untrusted';
import { countOf } from '@/shared/utils';
import { problemOf, readCalendar, type Calendar, type CalendarEvent } from './read';

const LABEL = "the operator's calendar";
const SESSION_DAYS = 7;
const SESSION_CHARS = 1_500;

const dayFormat = (timeZone: string): Intl.DateTimeFormat =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone });
const PLAIN_DAY = dayFormat('UTC');
const LOCAL_DAY = dayFormat(TIMEZONE);
const LOCAL_TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TIMEZONE });

const dayLabel = (day: string): string => PLAIN_DAY.format(Date.parse(`${day}T12:00:00Z`)).replace(',', '');

const momentLabel = (ms: number): string => `${LOCAL_DAY.format(ms).replace(',', '')} ${LOCAL_TIME.format(ms)}`;

const whenLabel = ({ first, last, time }: CalendarEvent): string => {
  if (!time) {
    return `${first === last ? dayLabel(first) : `${dayLabel(first)} – ${dayLabel(last)}`}, all day`;
  }
  return `${momentLabel(time.start)} – ${first === last ? LOCAL_TIME.format(time.end) : momentLabel(time.end)}`;
};

const lineOf = (event: CalendarEvent): string =>
  `- ${whenLabel(event)} · ${event.title || 'Untitled'}${event.calendar ? ` · ${event.calendar}` : ''}`;

const touching = ({ events }: Calendar, from: string, to: string): CalendarEvent[] =>
  events.filter((event) => event.first <= to && event.last >= from);

interface ViewRange {
  readonly from: string;
  readonly to: string;
  readonly now: Date;
  readonly maxChars: number;
}

/**
 * The events that touch `from` to `to`, cut at a whole line to `maxChars` in all. Titles and calendar names can be anyone's
 * words, so they appear only inside the wrapper; everything outside it is our own words, a date or a count.
 */
export const calendarText = (calendar: Calendar, { from, to, now, maxChars }: ViewRange): string => {
  const lines = touching(calendar, from, to).map(lineOf);
  const compose = (shown: number): string =>
    [
      ...(now.getTime() - calendar.updatedAt > DAY_MS
        ? [`As of ${momentLabel(calendar.updatedAt)}, and not updated since: say so when it matters.`]
        : []),
      lines.length === 0
        ? 'No events in the calendars shared with this agent.'
        : untrusted(LABEL, lines.slice(0, shown).join('\n')),
      ...(shown < lines.length
        ? [`…and ${lines.length - shown} more: use the \`calendar\` tool, or ask it for fewer days.`]
        : []),
      ...(calendar.pendingInvitations > 0
        ? [
            `${countOf(calendar.pendingInvitations, 'invitation')} through ${dayLabel(calendar.to)} not answered yet, titles withheld.`
          ]
        : [])
    ].join('\n');
  const fits = (shown: number): boolean => compose(shown).length <= maxChars;
  // Longest prefix that fits, by halving: each line only ever adds length.
  const longest = (low: number, high: number): number => {
    if (low >= high) {
      return low;
    }
    const middle = Math.ceil((low + high) / 2);
    return fits(middle) ? longest(middle, high) : longest(low, middle - 1);
  };
  return compose(fits(lines.length) ? lines.length : longest(0, lines.length - 1));
};

export interface SessionCalendar {
  /** The section for the session's context; null when there is nothing to say. */
  readonly content: string | null;
  readonly note: string;
}

/**
 * The next seven days, for a session's start. Null when nothing is shared. A file that can't be read is logged, and never
 * stops the session.
 */
export const sessionCalendar = (now: Date): SessionCalendar | null => {
  try {
    const read = readCalendar();
    if (read.state === 'none') {
      return null;
    }
    if (read.state !== 'ready') {
      log.warn(`[calendar] left out of the session: ${problemOf(read)}`);
      return { content: null, note: problemOf(read) };
    }
    const { calendar } = read;
    const today = todayDate(now);
    const week = shiftDate(today, SESSION_DAYS - 1);
    const to = week < calendar.to ? week : calendar.to;
    if (to < today || calendar.from > today) {
      return { content: null, note: 'out of date' };
    }
    const heading = `## Calendar\n\nWhat the operator has on, today through ${dayLabel(to)} (${TIMEZONE}). The \`calendar\` tool has the days after.\n\n`;
    const content =
      heading + calendarText(calendar, { from: today, to, now, maxChars: SESSION_CHARS - heading.length });
    return { content, note: countOf(touching(calendar, today, to).length, 'event') };
  } catch (error) {
    log.error('[calendar] left out of the session', error);
    return null;
  }
};

/**
 * One day for a brief, or null when that day isn't known.
 */
export const briefCalendar = (day: string, now: Date): string | null => {
  const read = readCalendar();
  if (read.state !== 'ready') {
    if (read.state !== 'none') {
      log.warn(`[calendar] left out of the brief: ${problemOf(read)}`);
    }
    return null;
  }
  const { from, to } = read.calendar;
  return day < from || day > to
    ? null
    : calendarText(read.calendar, { from: day, to: day, now, maxChars: SESSION_CHARS });
};
