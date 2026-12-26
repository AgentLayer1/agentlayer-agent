import { redrawHome } from '@/workstations/sidebar/feed';
import { FOLDERS } from '@/config';
import { emitRefusal } from '@/heartbeat/command';
import { TRIGGER } from '@/heartbeat/decide';
import { emitEvent, newEventId } from '@/heartbeat/inbox';
import { retireResultCard } from '@/heartbeat/results';
import { readRunner, readView, runnerLive } from '@/heartbeat/view';
import { kindOf, RUN_NOW } from '@/responsibilities/kinds';
import { clearError } from '@/responsibilities/ledger';
import { cachedRoots } from '@/responsibilities/load';
import { isRunnable, RESPONSIBILITY_STATUS } from '@/responsibilities/schema';
import { gatherCards } from '@/responsibilities/status';
import { matchCard, type ResponsibilityCard } from '@/responsibilities/view';
import { STATUS_FOR_VERB, setStatus } from '@/responsibilities/write';
import { ACTION_STATUS, reportAction, type ActionResult } from '@/shared/activity';
import { nowISO } from '@/shared/date';
import { CLI_COMMAND } from '@/shared/naming';
import { HEALTH, healthOf } from '../../mods/heartbeat/contract';

const USAGE = [
  `Usage: ${CLI_COMMAND} responsibility <command>`,
  '  list [--json]            Every responsibility, what needs you first',
  '  status <name> [--json]   One responsibility in full (a prefix of its name is enough)',
  '  next [--json]            The runnable responsibility due soonest',
  '  run <name>               Ask the heartbeat to run it now',
  '  pause|resume|retire <name>   Move its status, in the home’s own file',
  '  clear <name>             Set a failed job back to idle, when its failure needs nothing from you'
].join('\n');

/** What the sidebar's buttons and the CLI may do to one job. */
export const JOB_VERBS = ['run', 'pause', 'resume', 'retire', 'clear'] as const;
export type JobVerb = (typeof JOB_VERBS)[number];

const isJobVerb = (value: string | undefined): value is JobVerb => JOB_VERBS.some((verb) => verb === value);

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
    card.replaces ? `replaces: ${card.replaces}` : '',
    card.covers.length ? `covers: ${card.covers.join(', ')}` : '',
    card.schedule ? `schedule: ${card.scheduleText || card.schedule}${card.nextDueAt ? ` · next ${homeTime(card.nextDueAt)}` : ''}` : '',
    card.engage ? `speaks: ${card.engage}` : '',
    card.context ? `runs: ${card.context} context${card.model ? ` on ${card.model}` : ''} · ${card.runsToday}/${card.runsPerDay ?? '?'} today` : '',
    card.tools.length ? `tools: ${card.tools.join(', ')}` : '',
    card.commands.length ? `commands: ${card.commands.join(', ')}` : '',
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
  // A sidebar click names a job exactly: a stale tap must never land on another job its name prefixes.
  const card = args.includes('--exact') ? (cards.find(({ name }) => name === wanted) ?? null) : matchCard(cards, wanted);
  if (command === 'status' || isJobVerb(command)) {
    const noMatch = `No single responsibility matches "${wanted}".`;
    if (command === 'status' || !wanted) {
      if (!card) {
        console.error(wanted ? noMatch : USAGE);
        return 1;
      }
      if (command === 'status') {
        console.log(json ? JSON.stringify(card) : cardText(card));
        return 0;
      }
    }
    const result = card ? actOn(card, command, roots) : { status: ACTION_STATUS.failed, line: noMatch };
    const code = reportAction(result);
    redrawHome(FOLDERS.HOME);
    return code;
  }
  console.error(USAGE);
  return 1;
};

/** One verb on the job named exactly, never by a prefix, and how it went: what a sidebar click runs. */
export const actOnJob = async (verb: JobVerb, name: string): Promise<ActionResult> => {
  const roots = await cachedRoots();
  const card = gatherCards(roots).find((item) => item.name === name);
  return card ? actOn(card, verb, roots) : { status: ACTION_STATUS.failed, line: `No single responsibility matches "${name}".` };
};

// Run now, Pause, Resume, Retire or Clear on one job, and how it went.
const actOn = (card: ResponsibilityCard, command: JobVerb, roots: Awaited<ReturnType<typeof cachedRoots>>): ActionResult => {
  if (command === 'clear') {
    if (!clearError(card.name)) {
      return { status: ACTION_STATUS.unchanged, line: `${card.title} hasn’t failed; nothing to clear.` };
    }
    retireResultCard(card.name, new Date());
    return { status: ACTION_STATUS.applied, line: `Cleared · ${card.title}` };
  }
  const { runNow, postsCard } = kindOf(card);
  if (command === 'run' && !postsCard && healthOf(readView(), new Date()) === HEALTH.checks) {
    return {
      status: ACTION_STATUS.unchanged,
      line: `${card.title} needs Claude, and this heartbeat runs only checks. Switch it to Claude in the Mac app’s settings, or ask your agent for it in a session.`
    };
  }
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
      line: postsCard || runnerLive(readRunner(), new Date())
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
