import { LIVE_STATE, type LiveState } from '@/live/live';
import { CLI_COMMAND } from '@/shared/naming';
import { countOf, flagOf } from '@/shared/utils';
import { relTime } from '@/status/format';
import { GROUP_ORDER, readRoster, ROSTER_GROUP, type Roster, type RosterGroup, type RosterRow } from './roster';

const USAGE = [
  `Usage: ${CLI_COMMAND} sessions <command>`,
  '  roster [--json] [--hours=N] [--all]   The home’s sessions: what needs you, what works, what to look at before closing'
].join('\n');

const DEFAULT_HOURS = 24;

const HEADINGS: Record<RosterGroup, string> = {
  [ROSTER_GROUP.needsYou]: 'Needs you',
  [ROSTER_GROUP.working]: 'Working',
  [ROSTER_GROUP.review]: 'Review before closing',
  [ROSTER_GROUP.quieter]: 'Quieter'
};

const LIVE_WORDS: Record<LiveState, string> = {
  [LIVE_STATE.needsPermission]: 'waiting on a permission',
  [LIVE_STATE.waitingInput]: 'waiting on an answer',
  [LIVE_STATE.working]: 'working',
  [LIVE_STATE.idle]: 'open, idle'
};

const rowText = (row: RosterRow, number: number, now: number): string =>
  [
    `  ${String(number).padStart(2)}  ${row.title ?? row.id.slice(0, 8)}${row.runner ? ' (runner)' : ''}`,
    `      ${[row.host, row.live ? LIVE_WORDS[row.live] : 'no live signal', relTime(row.lastActive, now), row.branch].filter(Boolean).join(' · ')}`,
    ...(row.facts.length > 0 ? [`      ${row.facts.join(' · ')}`] : []),
    ...(row.next ? [`      next (from its last checkpoint): ${row.next}`] : []),
    ...(row.resume ? [`      resume: ${row.resume}`] : [])
  ].join('\n');

/** The roster as text: every group but Quieter listed, numbered across groups, Quieter counted unless `all`. */
export const rosterText = (roster: Roster, all: boolean, now = Date.now()): string => {
  const numbered = roster.rows.map((row, index) => ({ row, number: index + 1 }));
  const waiting = roster.rows.some((row) => row.group === ROSTER_GROUP.needsYou);
  const lead = waiting
    ? []
    : [roster.unread > 0 ? 'Nothing waiting in the sessions I could read.' : 'Nothing needs you.'];
  const groups = GROUP_ORDER.flatMap((group) => {
    const rows = numbered.filter(({ row }) => row.group === group);
    if (rows.length === 0) {
      return [];
    }
    if (group === ROSTER_GROUP.quieter && !all) {
      return [`${countOf(rows.length, 'quieter session')} (--all lists them)`];
    }
    return [HEADINGS[group], ...rows.map(({ row, number }) => rowText(row, number, now))];
  });
  const tail = [
    `Last ${roster.hours} hours`,
    ...(roster.unread > 0 ? [`${countOf(roster.unread, 'session file')} couldn't be read`] : [])
  ].join(' · ');
  return [...lead, ...groups, tail].join('\n');
};

const hoursArg = (args: readonly string[]): number | null => {
  const raw = flagOf(args, 'hours');
  const hours = raw === undefined ? DEFAULT_HOURS : Number(raw);
  return Number.isFinite(hours) && hours > 0 ? hours : null;
};

/** `sessions …`. Returns the process exit code. */
export const runSessionsCommand = (command: string | undefined, args: readonly string[]): number => {
  const hours = hoursArg(args);
  if (command !== 'roster' || hours === null) {
    console.error(USAGE);
    return 1;
  }
  const roster = readRoster(hours);
  console.log(args.includes('--json') ? JSON.stringify(roster) : rosterText(roster, args.includes('--all')));
  return 0;
};
