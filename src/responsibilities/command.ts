import { FOLDERS } from '@/config';
import { dropRequest } from '@/responsibilities/ledger';
import { defaultRoots } from '@/responsibilities/load';
import { gatherCards } from '@/responsibilities/status';
import { RESPONSIBILITY_STATUS } from '@/responsibilities/schema';
import { matchCard, type ResponsibilityCard } from '@/responsibilities/view';
import { STATUS_FOR_VERB, setStatus } from '@/responsibilities/write';
import { nowISO } from '@/shared/date';
import { CLI_COMMAND } from '@/shared/naming';

const USAGE = [
  `Usage: ${CLI_COMMAND} responsibility <command>`,
  '  list [--json]            Every responsibility, what needs you first',
  '  status <name> [--json]   One responsibility in full (a prefix of its name is enough)',
  '  next [--json]            The runnable responsibility due soonest',
  '  run <name>               Ask the heartbeat to run it now',
  '  pause|resume|retire <name>   Move its status, in the home’s own file'
].join('\n');

/** A stored instant as the home's own clock reads it: `2026-12-10 17:00`. */
const homeTime = (iso: string): string => nowISO(new Date(iso)).slice(0, 16).replace('T', ' ');

const rowText = (card: ResponsibilityCard, width: number): string =>
  `${card.dot} ${card.name.padEnd(width)}  ${card.group} · ${card.line}${card.nextDueAt ? ` · next ${homeTime(card.nextDueAt)}` : ''}${card.reviewDue ? ' · review due' : ''}`;

export const listText = (cards: readonly ResponsibilityCard[]): string => {
  if (cards.length === 0) {
    return `No responsibilities yet. Add one in ${FOLDERS.HOME_RESPONSIBILITIES}, or ask the agent to take one on.`;
  }
  const width = Math.max(...cards.map((card) => card.name.length));
  return cards.map((card) => rowText(card, width)).join('\n');
};

export const cardText = (card: ResponsibilityCard): string =>
  [
    `${card.dot} ${card.title} (${card.name}) · ${card.group}`,
    card.owns ? `owns: ${card.owns}` : '',
    card.doneWhen ? `done when: ${card.doneWhen}` : '',
    card.schedule ? `schedule: ${card.scheduleText || card.schedule}${card.nextDueAt ? ` · next ${homeTime(card.nextDueAt)}` : ''}` : '',
    card.engage ? `speaks: ${card.engage}${card.notify.length ? ` via ${card.notify.join(', ')}` : ''}` : '',
    card.context ? `runs: ${card.context} context${card.model ? ` on ${card.model}` : ''} · ${card.runsToday}/${card.runsPerDay ?? '?'} today` : '',
    card.tools.length ? `can read: ${card.tools.join(', ')}` : '',
    card.commands.length ? `commands: ${card.commands.join(', ')}` : '',
    card.grants.length ? `can do (granted): ${card.grants.join(', ')}` : '',
    ...Object.entries(card.settings).map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`),
    card.review ? `review: ${card.review}${card.reviewDue ? ' (due)' : ''}` : '',
    card.until ? `ends: ${card.until}` : '',
    `now: ${card.line}`,
    ...card.history.map((run) => `  ${homeTime(run.at)} ${run.outcome}: ${run.line}${run.report ? ` (${run.report})` : ''}`),
    ...card.errors.map((error) => `error: ${error}`),
    ...card.warnings.map((warning) => `warning: ${warning}`),
    ...card.files.map((file) => `file: ${file}`)
  ]
    .filter(Boolean)
    .join('\n');

const nameArg = (args: readonly string[]): string => args.find((arg) => !arg.startsWith('--')) ?? '';

/**
 * `responsibility …`: the CLI over responsibilities. Returns the process exit code.
 */
export const runResponsibilityCommand = async (command: string | undefined, args: readonly string[]): Promise<number> => {
  const json = args.includes('--json');
  const roots = await defaultRoots();
  const cards = gatherCards(roots);
  if (command === 'list') {
    console.log(json ? JSON.stringify(cards) : listText(cards));
    return 0;
  }
  if (command === 'next') {
    const next = cards
      .filter((card) => card.nextDueAt)
      .sort((first, second) => (first.nextDueAt ?? '').localeCompare(second.nextDueAt ?? ''))[0];
    console.log(
      json
        ? JSON.stringify(next ? { name: next.name, nextDueAt: next.nextDueAt } : null)
        : next?.nextDueAt
          ? `${next.name} ${homeTime(next.nextDueAt)}`
          : 'Nothing runnable.'
    );
    return 0;
  }
  const wanted = nameArg(args);
  const card = matchCard(cards, wanted);
  if (command === 'status' || command === 'run' || command === 'pause' || command === 'resume' || command === 'retire') {
    if (!card) {
      console.error(wanted ? `No single responsibility matches "${wanted}".` : USAGE);
      return 1;
    }
    if (command === 'status') {
      console.log(json ? JSON.stringify(card) : cardText(card));
      return 0;
    }
    if (command === 'run') {
      dropRequest(card.name, 'run', new Date().toISOString());
      console.log(`Asked the heartbeat to run ${card.name}; it starts at its next tick.`);
      return 0;
    }
    // A job paused before its first review date goes back to pilot: active needs a date to look at it again.
    const target = command === 'resume' && !card.review ? RESPONSIBILITY_STATUS.pilot : STATUS_FOR_VERB[command];
    const result = setStatus(roots, card.name, target);
    if (!result.ok) {
      console.error(result.errors.join('\n'));
      return 1;
    }
    console.log(`${card.name} is ${target} (${result.path}).`);
    return 0;
  }
  console.error(USAGE);
  return 1;
};
