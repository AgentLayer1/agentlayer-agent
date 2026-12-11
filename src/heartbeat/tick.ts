import { FILES, FOLDERS, TIMEZONE } from '@/config';
import { workRootsOf } from '@/home/work-roots';
import { readMergedSettings } from '@/home/settings-scope';
import { readLive } from '@/live/live';
import { handOutBrief } from '@/notes/command';
import { notesProblem, readNotes } from '@/notes/ledger';
import { notesOn, roomToday } from '@/notes/rules';
import { writeReport } from '@/reports/reports';
import { sendAlert, type AlertAdapter } from '@/responsibilities/alerts';
import { postRoutineCard } from '@/responsibilities/cards';
import { kindOf } from '@/responsibilities/kinds';
import { jobOf, readBook, updateBook, withJob, type JobBook } from '@/responsibilities/ledger';
import { cachedRoots, loadAll } from '@/responsibilities/load';
import { SHELL, type Policy, type ResponsibilityState, type Run } from '@/responsibilities/rules';
import { briefOf, ENGINE_TOOLS, feedsProposals, runnerAgentOf } from '@/responsibilities/runner';
import type { Agreement } from '@/responsibilities/schema';
import { gatherCards } from '@/responsibilities/status';
import { tasksFingerprint, tasksSection } from '@/responsibilities/tasks';
import { recentSessions } from '@/sessions/recent';
import { agentDisplayName } from '@/shared/agent-name';
import { env } from '@/shared/env';
import { log } from '@/shared/log';
import { pluginName } from '@/shared/naming';
import { syncRunning } from '@/shared/sync-lock';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { brainRefreshTools, homeLensTools, scoutTools } from '../../mods/heartbeat/beat';
import { DEFAULT_EVERY_MINUTES } from '../../mods/heartbeat/contract';
import { privateNames } from '../../mods/shared/private-names';
import { refreshTask } from './brief';
import { BRAIN, cardEnded, dayIn, decide, type DecideInput, type Effect, type Seen, type Start } from './decide';
import { healthOf } from './health';
import { consumeEvents, readInbox, type TriggerEvent } from './inbox';
import { refreshNow } from './refresh';
import { addBrainCards } from './tidy';
import { buildView, readRunner, readView, runnerLive, writeView, type HeartbeatView } from './view';

const INBOX_BATCH = 100;
const heartbeatLog = log.with('heartbeat');

/** How a tick reaches the operator's surfaces: its alerts, and the redraw after the book changed. */
export interface TickDeps {
  readonly alerts: readonly AlertAdapter[];
  readonly redraw: (home: string) => void;
}

/** The tick's answer to whoever called it: whether it was the live runner's, the runs for it, and when to tick next. */
export interface Answer {
  readonly runner: boolean;
  readonly runs: readonly Run[];
  readonly nextAt: string;
}

/** What every heartbeat verb says on a home the 1.4.0 upgrade hasn't moved yet. */
export const oldLayout = (): string => `This home's state is on the old layout; run /${pluginName()}:upgrade first.`;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

const records = <T>(value: unknown, pick: (item: Record<string, unknown>) => T | null): T[] =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const picked = typeof item === 'object' && item !== null && !Array.isArray(item) ? pick(item) : null;
        return picked === null ? [] : [picked];
      })
    : [];

const text = (item: Record<string, unknown>, key: string): string | null =>
  typeof item[key] === 'string' ? String(item[key]) : null;

/** What the runner says it saw, read from its JSON; null when there is none or it doesn't read as one. */
export const parseSeen = (raw: string): Seen | null => {
  if (!raw.trim()) {
    return null;
  }
  const data: unknown = (() => {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  })();
  if (
    typeof data !== 'object' ||
    data === null ||
    Array.isArray(data) ||
    !('token' in data) ||
    typeof data.token !== 'string'
  ) {
    return null;
  }
  const field = (key: string): unknown => Reflect.get(data, key);
  return {
    token: data.token,
    agents: strings(field('agents')),
    attached: records(field('attached'), (item) => {
      const [runId, agentId] = [text(item, 'runId'), text(item, 'agentId')];
      return runId && agentId ? { runId, agentId } : null;
    }),
    ended: records(field('ended'), (item) => {
      const [agentId, reason, answer] = [text(item, 'agentId'), text(item, 'reason'), text(item, 'answer')];
      return agentId && reason !== null && answer !== null ? { agentId, reason, answer } : null;
    }),
    worktrees: records(field('worktrees'), (item) => {
      const [agentId, path] = [text(item, 'agentId'), text(item, 'path')];
      return agentId && path ? { agentId, path } : null;
    }),
    workspaces: strings(field('workspaces'))
  };
};

// The newest sign of use from any session in the home but the runner's own, from every host's live files.
const lastUseOf = (now: Date, runnerSession: string | undefined): string | null =>
  readLive(now)
    .filter((session) => session.sessionId !== runnerSession)
    .map((session) => session.beat)
    .sort()
    .at(-1) ?? null;

const countJson = (folder: string): number =>
  existsSync(folder)
    ? readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
        .length
    : 0;

const inboxCounts = (): { waiting: number; rejected: number } => ({
  waiting: countJson(FOLDERS.INBOX),
  rejected: countJson(join(FOLDERS.INBOX, 'rejected'))
});

const pathsNamed = (book: JobBook, seen: Seen | undefined): ReadonlySet<string> =>
  new Set(
    [
      ...Object.values(book.jobs).flatMap((state) => [
        ...(state.worktrees ?? []),
        ...(state.run?.policy.worktrees ?? [])
      ]),
      ...(seen?.worktrees ?? []).map((item) => item.path)
    ].filter((path) => existsSync(path))
  );

interface Inputs {
  readonly base: Omit<DecideInput, 'book' | 'events' | 'tasksFingerprint' | 'existingPaths'>;
  readonly agreements: readonly Agreement[];
}

const gather = async (now: Date, seen: Seen | undefined): Promise<Inputs> => {
  const roots = await cachedRoots();
  const agreements = loadAll(roots).flatMap((item) => (item.kind === 'valid' ? [item.agreement] : []));
  const runner = readRunner();
  const refresh = await refreshNow(now);
  const notes = readNotes();
  return {
    agreements,
    base: {
      agreements,
      runner: runner ? { live: runnerLive(runner, now), token: runner.token, beatAt: runner.beatAt } : null,
      ...(seen ? { seen } : {}),
      lastUseAt: lastUseOf(now, runner?.session),
      refresh: { refreshedAt: refresh.refreshedAt, why: refresh.why },
      syncRunning: syncRunning(now.getTime()),
      notes: { on: env('AGENT_NOTES_SCOUT') === 'true', room: notesProblem() ? 0 : roomToday(notes, now) },
      lastTickAt: readView()?.tickedAt ?? null,
      everyMinutes: runner?.every ?? DEFAULT_EVERY_MINUTES,
      now,
      timeZone: TIMEZONE
    }
  };
};

interface BuildContext {
  readonly now: Date;
  readonly sessions: string;
  readonly workspaces: readonly string[];
  readonly plugin: string;
  readonly pluginTools: ReadonlySet<string>;
}

const builtInPolicy = (tools: readonly string[], overrides: Partial<Policy> = {}): Policy => ({
  tools: [...tools, ...ENGINE_TOOLS],
  shell: SHELL.none,
  commands: [],
  writes: [],
  grants: [],
  worktrees: [],
  answersDialogs: false,
  ...overrides
});

// The folders the engine shows every agent in its context, whose names the web scout may not carry out.
const workingFolders = (): string[] => [
  FOLDERS.HOME,
  ...workRootsOf(FOLDERS.HOME, readMergedSettings(FOLDERS.HOME).merged)
];

const agreementRun = (
  agreement: Agreement,
  state: ResponsibilityState,
  build: BuildContext,
  event: TriggerEvent | undefined
): Omit<Run, keyof Start | 'id'> => {
  const agent = runnerAgentOf(agreement, build.plugin, build.pluginTools, state.worktrees ?? []);
  const feed = feedsProposals(agreement) ? { sessions: build.sessions, workspaces: [...build.workspaces] } : undefined;
  const brief = briefOf(agreement, state, build.now, feed, event);
  return {
    agent: {
      type: `${build.plugin}:${agent.agentName}`,
      register: {
        name: agent.agentName,
        description: agent.description,
        prompt: agent.prompt,
        tools: agent.tools,
        ...(agent.model ? { model: agent.model } : {}),
        ...(agent.omitClaudeMd ? { omitClaudeMd: true } : {})
      }
    },
    prompt: kindOf(agreement).readsTasks ? `${brief}\n\n${tasksSection(build.now)}` : brief,
    policy: {
      tools: agent.tools,
      shell: SHELL.declared,
      commands: agent.commands,
      writes: agent.writeRoots,
      grants: agent.grants,
      worktrees: agent.worktrees,
      answersDialogs: true,
      proposesAs: agreement.name
    }
  };
};

const scoutRun = (build: BuildContext): Omit<Run, keyof Start | 'id'> | null => {
  const brief = handOutBrief(build.now, build.workspaces);
  if (!brief.prompt) {
    return null;
  }
  const web = brief.agent === 'scout';
  return {
    agent: { type: `${build.plugin}:${brief.agent}` },
    prompt: brief.prompt,
    policy: web
      ? builtInPolicy(scoutTools(build.plugin), { privateNames: privateNames(workingFolders(), brief.prompt) })
      : builtInPolicy(homeLensTools(build.plugin))
  };
};

const brainRun = (build: BuildContext): Omit<Run, keyof Start | 'id'> => ({
  agent: { type: `${build.plugin}:brain-refresh` },
  prompt: refreshTask(),
  policy: builtInPolicy(brainRefreshTools(build.plugin), { shell: SHELL.engine, writes: [FOLDERS.HOME] })
});

// Each start becomes the run the runner spawns: its agent, its brief and the policy its guard holds it to.
const buildRun = (
  start: Start,
  agreement: Agreement | undefined,
  state: ResponsibilityState,
  build: BuildContext
): Run | null => {
  const shape =
    start.job === BRAIN
      ? brainRun(build)
      : agreement && kindOf(agreement).kind === 'scout'
        ? scoutRun(build)
        : agreement
          ? agreementRun(agreement, state, build, start.event)
          : null;
  return shape
    ? {
        id: start.runId,
        job: start.job,
        trigger: start.trigger,
        startedAt: start.startedAt,
        deadlineAt: start.deadlineAt,
        runner: start.runner,
        ...shape
      }
    : null;
};

const pluginToolNames = async (fromRunner: boolean): Promise<ReadonlySet<string>> => {
  if (!fromRunner) {
    return new Set();
  }
  const { TOOLS } = await import('@/tools');
  return new Set(TOOLS.map((tool) => tool.name));
};

interface Locked {
  readonly book: JobBook;
  readonly effects: readonly Effect[];
  readonly nextAt: string;
  readonly runner: boolean;
  readonly entries: ReturnType<typeof readInbox>;
}

const applyAfter = async (
  effects: readonly Effect[],
  entries: ReturnType<typeof readInbox>,
  now: Date,
  deps: TickDeps
): Promise<void> => {
  const files = new Set(effects.flatMap((item) => (item.kind === 'consume' ? item.files : [])));
  consumeEvents(entries.filter((entry) => files.has(entry.file)));
  effects.forEach((item) => {
    if (item.kind === 'log') {
      heartbeatLog.info(item.line);
    }
  });
  const statuses = effects.flatMap((item) => (item.kind === 'status' ? [item] : []));
  if (statuses.length) {
    const roots = await cachedRoots();
    const { setStatus } = await import('@/responsibilities/write');
    statuses.forEach(({ job, status }) => setStatus(roots, job, status));
  }
  if (effects.some((item) => item.kind === 'brain-cards')) {
    addBrainCards(now);
  }
  const reports = await Promise.all(
    effects.flatMap((item) =>
      item.kind === 'report'
        ? [
            writeReport({
              category: 'responsibilities',
              slug: item.job,
              title: item.title,
              skill: 'responsibilities',
              status: item.status,
              body: item.body,
              extra: { responsibility: item.job }
            }).then(
              (written) => ({ runId: item.runId, job: item.job, path: written.relPath }),
              () => null
            )
          ]
        : []
    )
  );
  const alerts = await effects.reduce<Promise<number>>(
    async (sent, item) =>
      item.kind === 'alert'
        ? (await sent) +
          ((await sendAlert(deps.alerts, item.notify, `${agentDisplayName()} · ${item.title}`, item.body).catch(
            () => null
          ))
            ? 1
            : 0)
        : sent,
    Promise.resolve(0)
  );
  const written = reports.flatMap((item) => (item ? [item] : []));
  if (written.length || alerts) {
    const day = dayIn(now, TIMEZONE);
    updateBook((book) => {
      const withReports = written.reduce(
        (next, { job, runId, path }) =>
          withJob(next, job, {
            ...jobOf(next, job),
            history: jobOf(next, job).history.map((record) =>
              record.runId === runId ? { ...record, report: path } : record
            )
          }),
        book
      );
      const counts = withReports.day.day === day ? withReports.day : { day, runs: 0, notifications: 0 };
      return {
        next: { ...withReports, day: { ...counts, notifications: counts.notifications + alerts } },
        result: undefined
      };
    });
  }
  if (effects.some((item) => item.kind === 'dashboard')) {
    const { rebuildDashboards } = await import('@/status/html');
    await rebuildDashboards().catch((error: unknown) =>
      heartbeatLog.warn(`the dashboard didn't rebuild: ${String(error)}`)
    );
  }
};

/** The view as it stands now, from the book and the jobs' files; `tickedAt` is when it was made. */
export const viewNow = async (now: Date, tickedAt: string): Promise<HeartbeatView> => {
  const roots = await cachedRoots();
  const book = readBook();
  const byName = new Map(
    loadAll(roots).flatMap((item) => (item.kind === 'valid' ? [[item.agreement.name, item.agreement] as const] : []))
  );
  const refresh = await refreshNow(now);
  return buildView({
    tickedAt,
    book,
    cards: gatherCards(roots, now, book),
    runner: readRunner(),
    needsRunner: (job) => (job === BRAIN ? true : kindOf(byName.get(job) ?? {}).needsRunner),
    day: dayIn(now, TIMEZONE),
    refreshedAt: refresh.refreshedAt,
    notesSent: notesProblem() ? 0 : notesOn(readNotes(), now).length,
    inbox: inboxCounts()
  });
};

/**
 * One heartbeat: read the inbox, decide, start what the live runner may run, apply what needs no model, and write the
 * book and the view. Safe to call any number of times, from cron or from the runner's tab; the book's lock serialises it.
 */
export const tick = async (seen: Seen | undefined, deps: TickDeps, now: Date = new Date()): Promise<Answer> => {
  if (!existsSync(FILES.LAYOUT)) {
    throw new Error(oldLayout());
  }
  const { base, agreements } = await gather(now, seen);
  const byName = new Map(agreements.map((agreement) => [agreement.name, agreement]));
  const first = readBook();
  const before = readView();
  // Only the live runner's tick starts runs, so only it pays for what building one reads: the open sessions and the tools.
  const fromRunner = seen !== undefined && base.runner?.live === true && seen.token === base.runner.token;
  const sessions = fromRunner ? await recentSessions() : '';
  const fingerprint = fromRunner ? tasksFingerprint(now, sessions) : null;
  const build: BuildContext = {
    now,
    sessions,
    workspaces: seen?.workspaces ?? [],
    plugin: pluginName(),
    pluginTools: await pluginToolNames(fromRunner)
  };
  const locked = updateBook((book): { next: JobBook; result: Locked } => {
    const entries = readInbox({ limit: INBOX_BATCH });
    const input: DecideInput = {
      ...base,
      book,
      events: entries,
      tasksFingerprint: fingerprint,
      existingPaths: pathsNamed(book, seen)
    };
    const decision = decide(input);
    const carded = decision.effects
      .flatMap((item) => (item.kind === 'card' ? [item] : []))
      .reduce<{ book: JobBook; effects: readonly Effect[] }>(
        (acc, card) => {
          const agreement = byName.get(card.job);
          if (!agreement) {
            return acc;
          }
          const ended = cardEnded(input, acc.book, card.job, card.runId, postRoutineCard(agreement, now));
          return { book: ended.book, effects: [...acc.effects, ...ended.effects] };
        },
        { book: decision.book, effects: decision.effects }
      );
    const started = decision.starts.reduce((next, start) => {
      const run = buildRun(start, byName.get(start.job), jobOf(next, start.job), build);
      return run ? withJob(next, start.job, { ...jobOf(next, start.job), run }) : next;
    }, carded.book);
    return {
      next: started,
      result: {
        book: started,
        effects: carded.effects,
        nextAt: decision.answer.nextAt,
        runner: decision.answer.runner,
        entries
      }
    };
  });
  await applyAfter(locked.effects, locked.entries, now, deps);
  const view = await viewNow(now, now.toISOString());
  writeView(view);
  // The surfaces redraw from the view, never on a clock, so a change of health redraws them as a changed book does.
  if (JSON.stringify(locked.book) !== JSON.stringify(first) || healthOf(before, now) !== healthOf(view, now)) {
    deps.redraw(FOLDERS.HOME);
  }
  const token = base.runner?.token;
  return {
    runner: locked.runner,
    runs: locked.runner
      ? Object.values(locked.book.jobs).flatMap((state) => (state.run && state.run.runner === token ? [state.run] : []))
      : [],
    nextAt: locked.nextAt
  };
};
