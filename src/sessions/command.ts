import { CLI_COMMAND } from '@/shared/naming';
import { readRoster, ROSTER_GROUP, type Roster, type RosterGroup, type RosterRow } from './roster';

const USAGE = [
  `Usage: ${CLI_COMMAND} sessions <command>`,
  '  roster [--json] [--hours N] [--all]   The home’s sessions: what needs you, what works, what to look at before closing'
].join('\n');

const DEFAULT_HOURS = 24;

const HEADINGS: Record<RosterGroup, string> = {
  [ROSTER_GROUP.needsYou]: 'Needs you',
  [ROSTER_GROUP.working]: 'Working',
  [ROSTER_GROUP.review]: 'Review before closing',
  [ROSTER_GROUP.quieter]: 'Quieter'
};

const LIVE_WORDS: Record<string, string> = {
  'needs-permission': 'waiting on a permission',
  'waiting-input': 'waiting on an answer',
  working: 'working',
  idle: 'open, idle'
};

const ago = (at: string, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  return minutes < 60
    ? `${minutes}m ago`
    : minutes < 48 * 60
      ? `${Math.floor(minutes / 60)}h ago`
      : `${Math.floor(minutes / 1440)}d ago`;
};

const rowText = (row: RosterRow, number: number, now: number): string =>
  [
    `  ${String(number).padStart(2)}  ${row.title ?? row.id.slice(0, 8)}${row.runner ? ' (runner)' : ''}`,
    `      ${[row.host, row.live ? LIVE_WORDS[row.live] : 'no live signal', ago(row.lastActive, now), row.branch].filter(Boolean).join(' · ')}`,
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
  const groups = Object.values(ROSTER_GROUP).flatMap((group) => {
    const rows = numbered.filter(({ row }) => row.group === group);
    if (rows.length === 0) {
      return [];
    }
    if (group === ROSTER_GROUP.quieter && !all) {
      return [`${rows.length} quieter session${rows.length === 1 ? '' : 's'} (--all lists them)`];
    }
    return [HEADINGS[group], ...rows.map(({ row, number }) => rowText(row, number, now))];
  });
  const tail = [
    `Last ${roster.hours} hours`,
    ...(roster.unread > 0 ? [`${roster.unread} session file${roster.unread === 1 ? '' : 's'} couldn't be read`] : [])
  ].join(' · ');
  return [...lead, ...groups, tail].join('\n');
};

const hoursArg = (args: readonly string[]): number | null => {
  const at = args.findIndex((arg) => arg === '--hours' || arg.startsWith('--hours='));
  if (at === -1) {
    return DEFAULT_HOURS;
  }
  const raw = args[at]?.includes('=') ? args[at]?.split('=')[1] : args[at + 1];
  const hours = Number(raw);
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
