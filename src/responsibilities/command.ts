import { redrawHome } from '@/adapters';
import { FOLDERS } from '@/config';
import { emitRefusal } from '@/heartbeat/command';
import { TRIGGER } from '@/heartbeat/decide';
import { emitEvent, newEventId } from '@/heartbeat/inbox';
import { readRunner, runnerLive } from '@/heartbeat/view';
import { kindOf, RUN_NOW } from '@/responsibilities/kinds';
import { cachedRoots } from '@/responsibilities/load';
import { isRunnable, RESPONSIBILITY_STATUS } from '@/responsibilities/schema';
import { gatherCards } from '@/responsibilities/status';
import { matchCard, type ResponsibilityCard } from '@/responsibilities/view';
import { STATUS_FOR_VERB, setStatus } from '@/responsibilities/write';
import { ACTION_STATUS, recordActivity, type ActionResult } from '@/shared/activity';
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

/** A stored instant as the home's own clock reads it: `17:00` today, `2026-12-09 17:00` any other day. */
const homeTime = (iso: string, now = new Date()): string => {
  const at = nowISO(new Date(iso)).slice(0, 16).replace('T', ' ');
  return at.startsWith(nowISO(now).slice(0, 10)) ? at.slice(11) : at;
};

// The state in the home's words, with when it began; a line that already says its lane doesn't say it twice.
const nowText = (card: ResponsibilityCard): string => {
  const since = card.waitingSince ?? card.runningSince;
  const line = card.line.startsWith(card.group) ? card.line : `${card.group} · ${card.line}`;
  return `${line}${since ? ` since ${homeTime(since)}` : ''}`;
};

const rowText = (card: ResponsibilityCard, width: number): string =>
  `${card.dot} ${card.name.padEnd(width)}  ${nowText(card)}${card.nextDueAt ? ` · next ${homeTime(card.nextDueAt)}` : ''}${card.reviewDue ? ' · review due' : ''}`;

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
    card.tools.length ? `tools: ${card.tools.join(', ')}` : '',
    card.commands.length ? `commands: ${card.commands.join(', ')}` : '',
    card.grants.length ? `can do (granted): ${card.grants.join(', ')}` : '',
    ...Object.entries(card.settings).map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`),
    card.review ? `review: ${card.review}${card.reviewDue ? ' (due)' : ''}` : '',
    card.until ? `ends: ${card.until}` : '',
    `now: ${nowText(card)}`,
    ...card.history.map((run) => `  ${homeTime(run.at)} ${run.outcome}: ${run.line}${run.report ? ` (${run.report})` : ''}`),
    ...card.errors.map((error) => `error: ${error}`),
    ...card.warnings.map((warning) => `warning: ${warning}`),
    ...card.files.map((file) => `file: ${file}`)
  ]
    .filter(Boolean)
    .join('\n');

const nameArg = (args: readonly string[]): string => args.find((arg) => !arg.startsWith('--')) ?? '';

const reload = async (): Promise<number> => {
  const fresh = await cachedRoots(true);
  console.log(JSON.stringify({ plugins: fresh.plugins.length }));
  return 0;
};

/**
 * `responsibility …`: the CLI over responsibilities. Returns the process exit code.
 */
export const runResponsibilityCommand = async (command: string | undefined, args: readonly string[]): Promise<number> => {
  const json = args.includes('--json');
  if (command === 'reload') {
    return reload();
  }
  const roots = await cachedRoots();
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
  // The sidebar's console names a job exactly: a stale tap must never land on another job its name prefixes.
  const card = args.includes('--exact') ? (cards.find(({ name }) => name === wanted) ?? null) : matchCard(cards, wanted);
  if (command === 'status' || command === 'run' || command === 'pause' || command === 'resume' || command === 'retire') {
    if (!card) {
      const missing = wanted ? `No single responsibility matches "${wanted}".` : USAGE;
      console.error(missing);
      if (wanted && command !== 'status') {
        recordActivity({ verb: command, target: wanted, status: ACTION_STATUS.failed, line: missing });
      }
      return 1;
    }
    if (command === 'status') {
      console.log(json ? JSON.stringify(card) : cardText(card));
      return 0;
    }
    const result = actOn(card, command, roots);
    (result.status === ACTION_STATUS.failed ? console.error : console.log)(result.line);
    recordActivity({ verb: command, target: card.name, ...result });
    redrawHome(FOLDERS.HOME);
    return result.status === ACTION_STATUS.failed ? 1 : 0;
  }
  console.error(USAGE);
  return 1;
};

// Run now, Pause, Resume or Retire on one job, and how it went.
const actOn = (
  card: ResponsibilityCard,
  command: 'run' | 'pause' | 'resume' | 'retire',
  roots: Awaited<ReturnType<typeof cachedRoots>>
): ActionResult => {
  const { runNow } = kindOf(card);
  if (command === 'run' && runNow !== RUN_NOW.request) {
    return {
      status: ACTION_STATUS.unchanged,
      line:
        runNow === RUN_NOW.ownClock
          ? `${card.name} posts its card on its own clock (${card.scheduleText || card.schedule}); start the session it opens from the deck any time.`
          : runNow === RUN_NOW.withBrain
            ? `${card.name} runs beside each brain refresh; /heartbeat scout runs it at once, from any Claude Code tab.`
            : `${card.name} runs at the heartbeat's interval while you're around; /heartbeat now runs it at once.`
    };
  }
  // The heartbeat drops an event for a job that's off, so a Run now there would vanish unrun.
  if (command === 'run' && !isRunnable({ status: card.status ?? null })) {
    return { status: ACTION_STATUS.failed, line: `${card.name} is ${card.status ?? card.group}; switch it on before running it.` };
  }
  if (command === 'run') {
    const refused = emitRefusal();
    if (refused) {
      return { status: ACTION_STATUS.failed, line: refused };
    }
    emitEvent({ v: 1, id: newEventId('cli'), kind: TRIGGER.run, source: 'cli', at: new Date().toISOString(), job: card.name });
    return {
      status: ACTION_STATUS.requested,
      line: runnerLive(readRunner(), new Date())
        ? `Run requested · ${card.title}`
        : `Run requested · ${card.title} · waiting for a runner: run /heartbeat in a Claude Code tab`
    };
  }
  // A job paused before its first review date goes back to pilot: active needs a date to look at it again.
  const target = command === 'resume' && !card.review && !kindOf(card).builtIn ? RESPONSIBILITY_STATUS.pilot : STATUS_FOR_VERB[command];
  const result = setStatus(roots, card.name, target);
  return result.ok
    ? { status: ACTION_STATUS.applied, line: `${target === RESPONSIBILITY_STATUS.paused ? 'Paused' : `Now ${target}`} · ${card.title}` }
    : { status: ACTION_STATUS.failed, line: result.errors.join('; ') };
};
