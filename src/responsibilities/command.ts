import { ALERT_ADAPTERS, redrawHome } from '@/adapters';
import { FOLDERS } from '@/config';
import { readHeartbeat } from '@/heartbeat/ledger';
import { writeReport } from '@/reports/reports';
import { sendAlert } from '@/responsibilities/alerts';
import { dropRequest, readDay, readRequests, readState, writeState } from '@/responsibilities/ledger';
import { cachedRoots, loadAll, type Roots } from '@/responsibilities/load';
import { mayRun, RUN_STATE, TERM, termOf } from '@/responsibilities/rules';
import {
  ANSWER_MAX_CHARS,
  briefOf,
  feedsProposals,
  HOME_DAILY_RUNS,
  LOST_ANSWER,
  lostRuns,
  planDue,
  recordEnd,
  recordStart,
  runnerAgents,
  type EndDeps
} from '@/responsibilities/runner';
import { HANDLER, isRunnable, RESPONSIBILITY_STATUS, type Agreement, type Loaded } from '@/responsibilities/schema';
import { tasksFingerprint, tasksSection } from '@/responsibilities/tasks';
import { postRoutineCard } from '@/responsibilities/cards';
import { nextDue } from '@/responsibilities/schedule';
import { gatherCards } from '@/responsibilities/status';
import { matchCard, type ResponsibilityCard } from '@/responsibilities/view';
import { STATUS_FOR_VERB, setStatus } from '@/responsibilities/write';
import { recentSessions } from '@/sessions/recent';
import { agentDisplayName } from '@/shared/agent-name';
import { nowISO } from '@/shared/date';
import { CLI_COMMAND, pluginName } from '@/shared/naming';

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
const flag = (args: readonly string[], key: string): string | undefined =>
  args.find((arg) => arg.startsWith(`--${key}=`))?.slice(key.length + 3);

const validAgreements = (loaded: readonly Loaded[]): Agreement[] =>
  loaded.flatMap((item) => (item.kind === 'valid' ? [item.agreement] : []));

// The heartbeat's own verbs: what to register, what's due, the brief, and the bookkeeping at a run's start and end.
const kernel = async (command: string, args: readonly string[], roots: Roots): Promise<number | null> => {
  const now = new Date();
  const day = nowISO(now).slice(0, 10);
  if (command === 'reload') {
    const fresh = await cachedRoots(true);
    console.log(JSON.stringify({ plugins: fresh.plugins.length }));
    return 0;
  }
  if (command === 'agents') {
    const { TOOLS } = await import('@/tools');
    console.log(JSON.stringify(runnerAgents(loadAll(roots), pluginName(), new Set(TOOLS.map((tool) => tool.name)), day)));
    return 0;
  }
  if (command === 'due') {
    // Only the heartbeat that holds the home acts: a tab another took it from, or one turned off, changes nothing.
    const owner = flag(args, 'owner');
    if (owner !== undefined && readHeartbeat()?.owner !== owner) {
      console.log(JSON.stringify({ owner: false }));
      return 0;
    }
    const moved = applyTerms(roots, validAgreements(loadAll(roots)), day, now);
    const agreements = validAgreements(loadAll(roots));
    // One at a time, as the card jobs below: each end counts the day's alerts in one file.
    const lost = lostRuns(agreements, readState, now);
    await lost.reduce(async (previous, run) => {
      await previous;
      await recordEnd(run, LOST_ANSWER, now, endDeps());
    }, Promise.resolve());
    // A schedule that has never run counts from when the heartbeat first saw it switched on.
    const unarmed = agreements
      .filter(isRunnable)
      .map((agreement) => ({ name: agreement.name, state: readState(agreement.name) }))
      .filter(({ state }) => !state.lastRunAt && !state.armedAt);
    unarmed.forEach(({ name, state }) => writeState(name, { ...state, armedAt: now.toISOString() }));
    // A card job posts its proposal here once its clock comes round, with no agent; one at a time, since each writes the
    // deck. Its next time wakes the due clock, though it never enters the queue.
    const cardsDueAt = agreements
      .filter((agreement) => agreement.handler === HANDLER.card && isRunnable(agreement) && termOf(agreement, day) !== TERM.ended)
      .map((agreement) => ({ agreement, at: nextDue(agreement.schedule, readState(agreement.name), now)?.getTime() ?? Infinity }));
    const cardJobs = cardsDueAt.filter(({ at }) => at <= now.getTime()).map(({ agreement }) => agreement);
    await cardJobs.reduce(async (previous, agreement) => {
      await previous;
      recordStart(agreement, now);
      await recordEnd(agreement, postRoutineCard(agreement, now), now, endDeps());
    }, Promise.resolve());
    if (moved || lost.length + unarmed.length + cardJobs.length > 0) {
      redrawHome(FOLDERS.HOME);
    }
    const counts = readDay(day);
    const plan = planDue({
      agreements,
      stateOf: (name) => readState(name),
      requests: readRequests(),
      homeRunsToday: counts.runs,
      homeCap: HOME_DAILY_RUNS,
      day,
      now
    });
    const cardNext = cardsDueAt
      .filter(({ at }) => at > now.getTime() && Number.isFinite(at))
      .map(({ at }) => new Date(at).toISOString());
    const nextAt = [plan.nextAt, ...cardNext].filter((at): at is string => typeof at === 'string').sort()[0] ?? null;
    console.log(JSON.stringify({ ...plan, nextAt }));
    return 0;
  }
  const agreement = validAgreements(loadAll(roots)).find((item) => item.name === nameArg(args));
  if (command === 'skipped' && agreement) {
    // No run was spent, so its last run stands; the card says why it passed.
    const why = flag(args, 'why') ?? 'nothing to do';
    writeState(agreement.name, { ...readState(agreement.name), lastLine: `skipped: ${why}` });
    redrawHome(FOLDERS.HOME);
    return 0;
  }
  if (command === 'brief' || command === 'started' || command === 'ended') {
    if (!agreement) {
      console.error(`No valid responsibility named "${nameArg(args)}".`);
      return 1;
    }
    if (command === 'brief') {
      const feed = feedsProposals(agreement) ? { sessions: await recentSessions(), workspaces: parseList(flag(args, 'workspaces')) } : undefined;
      const state = readState(agreement.name);
      if (agreement.handler === HANDLER.tasks) {
        // While nothing it reads has changed since its last good run, a run would propose the same: skip, spend nothing.
        const forced = args.includes('--force');
        const capped = mayRun(agreement, state, 0, Infinity, day);
        if (!forced && !capped.ok) {
          console.log(`skip: ${capped.skip}`);
          return 0;
        }
        if (!forced && tasksFingerprint(now, feed?.sessions ?? '') === state.fingerprint) {
          console.log(`skip: nothing changed since ${state.lastRunAt ? homeTime(state.lastRunAt) : 'the last run'}`);
          return 0;
        }
        console.log(`${briefOf(agreement, state, now, feed)}\n\n${tasksSection(now)}`);
        return 0;
      }
      console.log(briefOf(agreement, state, now, feed));
      return 0;
    }
    if (command === 'started') {
      recordStart(agreement, now);
      redrawHome(FOLDERS.HOME);
      return 0;
    }
    const seconds = Number(flag(args, 'seconds'));
    // The answer comes on stdin: a run's whole final message can be longer than one command-line argument may be.
    const answer = (flag(args, 'answer') ?? (process.stdin.isTTY ? '' : await Bun.stdin.text())).slice(0, ANSWER_MAX_CHARS);
    const worktrees = parseList(flag(args, 'worktrees'));
    const result = await recordEnd(agreement, answer, now, endDeps(), {
      ...(Number.isFinite(seconds) ? { seconds } : {}),
      worktrees
    });
    // What it read after it ran, its own new cards included, so the next wake skips until something else changes.
    if (agreement.handler === HANDLER.tasks && result.outcome !== RUN_STATE.error) {
      writeState(agreement.name, { ...readState(agreement.name), fingerprint: tasksFingerprint(now, await recentSessions()) });
    }
    redrawHome(FOLDERS.HOME);
    console.log(JSON.stringify(result));
    return 0;
  }
  return null;
};

const endDeps = (): EndDeps => ({
  agentName: agentDisplayName(),
  writeReport: async (name, title, body, status) =>
    (await writeReport({ category: 'responsibilities', slug: name, title, skill: 'responsibilities', status, body, extra: { responsibility: name } })).relPath,
  alert: (wanted, title, body) => sendAlert(ALERT_ADAPTERS, wanted, title, body)
});

const parseList = (raw: string | undefined): string[] => {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
};

// A job past its end retires; one a week past its review pauses and says so, so nothing runs forever unreviewed. True when
// any moved.
const applyTerms = (roots: Roots, agreements: readonly Agreement[], day: string, now: Date): boolean =>
  agreements
    .filter(isRunnable)
    .map((agreement) => {
      const term = termOf(agreement, day);
      if (term === TERM.ended) {
        return setStatus(roots, agreement.name, RESPONSIBILITY_STATUS.retired).ok;
      }
      if (term === TERM.pauseForReview && setStatus(roots, agreement.name, RESPONSIBILITY_STATUS.paused).ok) {
        const needs = `paused: its review was due ${agreement.review ?? ''}; give it a new review date to switch it back on`;
        writeState(agreement.name, { ...readState(agreement.name), state: RUN_STATE.needsYou, needs, lastLine: needs, since: now.toISOString() });
        return true;
      }
      return false;
    })
    .some(Boolean);

/**
 * `responsibility …`: the CLI over responsibilities. Returns the process exit code.
 */
export const runResponsibilityCommand = async (command: string | undefined, args: readonly string[]): Promise<number> => {
  const json = args.includes('--json');
  const roots = await cachedRoots();
  const handled = command ? await kernel(command, args, roots) : null;
  if (handled !== null) {
    return handled;
  }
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
    if (command === 'run' && card.handler) {
      console.log(
        card.handler === HANDLER.card
          ? `${card.name} posts its card on its own clock (${card.scheduleText || card.schedule}); start the session it opens from the deck any time.`
          : card.handler === HANDLER.scout
            ? `${card.name} runs beside each brain refresh; /heartbeat scout in the heartbeat's tab runs it at once.`
            : `${card.name} runs each time the heartbeat wakes; /heartbeat now runs it at once.`
      );
      return 0;
    }
    // A request waits until the job runs, so one left on a job that's off would fire the moment it's switched on.
    if (command === 'run' && !isRunnable({ status: card.status ?? null })) {
      console.error(`${card.name} is ${card.status ?? card.group}; switch it on before running it.`);
      return 1;
    }
    if (command === 'run') {
      dropRequest(card.name, 'run', new Date().toISOString());
      console.log(`Asked the heartbeat to run ${card.name}; it starts at its next tick.`);
      return 0;
    }
    // A job paused before its first review date goes back to pilot: active needs a date to look at it again.
    const target = command === 'resume' && !card.review && !card.handler ? RESPONSIBILITY_STATUS.pilot : STATUS_FOR_VERB[command];
    const result = setStatus(roots, card.name, target);
    if (!result.ok) {
      console.error(result.errors.join('\n'));
      return 1;
    }
    redrawHome(FOLDERS.HOME);
    console.log(`${card.name} is ${target} (${result.path}).`);
    return 0;
  }
  console.error(USAGE);
  return 1;
};
