import { FILES, FOLDERS, TIMEZONE } from '@/config';
import { workRootsOf } from '@/home/work-roots';
import { readMergedSettings } from '@/home/settings-scope';
import { readLive } from '@/live/live';
import { nextBrief, recordLens } from '@/notes/command';
import { notesProblem, readNotes } from '@/notes/ledger';
import { notesOn, roomToday } from '@/notes/rules';
import { writeReport } from '@/reports/reports';
import { sendAlert, type AlertAdapter } from '@/responsibilities/alerts';
import { postRoutineCard } from '@/responsibilities/cards';
import { KINDS, kindOf } from '@/responsibilities/kinds';
import { dayOf, jobOf, readBook, updateBook, withJob, type JobBook } from '@/responsibilities/ledger';
import { cachedRoots, loadAll } from '@/responsibilities/load';
import { SHELL, type AgentDef, type Policy, type ResponsibilityState, type Run } from '@/responsibilities/rules';
import { briefOf, feedsProposals, runnerAgentOf, type RunEvents } from '@/responsibilities/runner';
import type { Agreement, Loaded } from '@/responsibilities/schema';
import { cardsOf } from '@/responsibilities/status';
import { tasksFingerprint, tasksSection } from '@/responsibilities/tasks';
import { recentSessions } from '@/sessions/recent';
import { agentDisplayName } from '@/shared/agent-name';
import { env } from '@/shared/env';
import { log } from '@/shared/log';
import { pluginName } from '@/shared/naming';
import { syncRunning } from '@/shared/sync-lock';
import { existsSync } from 'node:fs';
import { brainRefreshAgent, homeLensAgent, scoutAgent } from '../../mods/heartbeat/agents';
import { ENGINE_TOOLS } from '../../mods/heartbeat/beat';
import { DEFAULT_EVERY_MINUTES, healthOf } from '../../mods/heartbeat/contract';
import { privateNames } from '../../mods/shared/private-names';
import { refreshTask } from './brief';
import {
  BRAIN,
  cardEnded,
  dayIn,
  decide,
  releaseClaim,
  type DecideInput,
  type Effect,
  type Seen,
  type Start
} from './decide';
import { consumeEvents, inboxCounts, readInbox, type InboxEntry } from './inbox';
import { refreshedAtNow, refreshNow } from './refresh';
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
    typeof data.token !== 'string' ||
    !('agents' in data) ||
    !Array.isArray(data.agents)
  ) {
    return null;
  }
  const field = (key: string): unknown => Reflect.get(data, key);
  return {
    token: data.token,
    agents: strings(data.agents),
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
    workspaces: strings(field('workspaces')),
    folders: strings(field('folders')),
    ...(field('off') === true ? { off: true } : {})
  };
};

// The newest sign of use from any session in the home but the runner's own, from every host's live files.
const lastUseOf = (now: Date, runnerSession: string | undefined): string | null =>
  readLive(now)
    .filter((session) => session.sessionId !== runnerSession)
    .map((session) => session.beat)
    .sort()
    .at(-1) ?? null;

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

type Base = Omit<DecideInput, 'book' | 'events' | 'runner' | 'tasksFingerprint' | 'existingPaths'> & {
  readonly loaded: readonly Loaded[];
};

const agreementsIn = (loaded: readonly Loaded[]): Agreement[] =>
  loaded.flatMap((item) => (item.kind === 'valid' ? [item.agreement] : []));

const gather = async (now: Date, seen: Seen | undefined): Promise<Base> => {
  const runner = readRunner();
  const refresh = await refreshNow(now);
  const notes = readNotes();
  const loaded = loadAll(await cachedRoots());
  return {
    loaded,
    agreements: agreementsIn(loaded),
    ...(seen ? { seen } : {}),
    lastUseAt: lastUseOf(now, runner?.session),
    refresh: { refreshedAt: refresh.refreshedAt, why: refresh.why },
    syncRunning: syncRunning(now.getTime()),
    notes: { on: env('AGENT_NOTES_SCOUT') === 'true', room: notesProblem() ? 0 : roomToday(notes, now) },
    lastTickAt: readView()?.tickedAt ?? null,
    everyMinutes: runner?.every ?? DEFAULT_EVERY_MINUTES,
    now,
    timeZone: TIMEZONE
  };
};

interface BuildContext {
  readonly now: Date;
  readonly sessions: string;
  readonly workspaces: readonly string[];
  /** The folders the runner's session can see, beside the home's own settings' (`Seen.folders`). */
  readonly folders: readonly string[];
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

// The folders the engine shows every agent in its context, whose names the web scout may not carry out: the home's,
// those its settings grant, and those the runner's session sees from every settings source.
const workingFolders = (seen: readonly string[]): string[] => [
  ...new Set([FOLDERS.HOME, ...workRootsOf(FOLDERS.HOME, readMergedSettings(FOLDERS.HOME).merged), ...seen])
];

// A heartbeat agent as a run carries it: its type, and its whole definition for the runner to register.
const builtInAgent = (plugin: string, def: AgentDef): Run['agent'] => ({ type: `${plugin}:${def.name}`, register: def });

const agreementRun = (agreement: Agreement, state: ResponsibilityState, build: BuildContext, raised: RunEvents): RunShape => {
  const agent = runnerAgentOf(agreement, build.plugin, build.pluginTools, state.worktrees ?? []);
  const feed = feedsProposals(agreement) ? { sessions: build.sessions, workspaces: [...build.workspaces] } : undefined;
  const brief = briefOf(agreement, state, build.now, feed, raised);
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
    prompt: kindOf(agreement).kind === KINDS.tasks.kind ? `${brief}\n\n${tasksSection(build.now)}` : brief,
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

type RunShape = Omit<Run, keyof Start | 'id'>;

// The lens is recorded once the book's lock is released, so the notes' lease never waits inside the book's.
const scoutRun = (build: BuildContext): { shape: RunShape; lens: string } | null => {
  const brief = nextBrief(build.now, build.workspaces);
  if (!brief.prompt) {
    return null;
  }
  const agent = brief.agent === 'scout' ? scoutAgent(build.plugin) : homeLensAgent(build.plugin);
  return {
    lens: brief.lens,
    shape: {
      agent: builtInAgent(build.plugin, agent),
      prompt: brief.prompt,
      policy:
        brief.agent === 'scout'
          ? builtInPolicy(agent.tools, { privateNames: privateNames(workingFolders(build.folders), brief.prompt) })
          : builtInPolicy(agent.tools)
    }
  };
};

const brainRun = (build: BuildContext): RunShape => {
  const agent = brainRefreshAgent(build.plugin);
  return {
    agent: builtInAgent(build.plugin, agent),
    prompt: refreshTask(),
    policy: builtInPolicy(agent.tools, { shell: SHELL.engine, writes: [FOLDERS.HOME] })
  };
};

const shapeOf = (
  start: Start,
  agreement: Agreement | undefined,
  state: ResponsibilityState,
  build: BuildContext
): { shape: RunShape; lens?: string } | null => {
  if (start.job === BRAIN) {
    return { shape: brainRun(build) };
  }
  if (!agreement) {
    return null;
  }
  return kindOf(agreement).kind === KINDS.scout.kind
    ? scoutRun(build)
    : { shape: agreementRun(agreement, state, build, { events: start.events ?? [], dropped: start.dropped }) };
};

// Each start becomes the run the runner spawns: its agent, its brief and the policy its guard holds it to.
const buildRun = (
  start: Start,
  agreement: Agreement | undefined,
  state: ResponsibilityState,
  build: BuildContext
): { run: Run; lens?: string } | null => {
  const built = shapeOf(start, agreement, state, build);
  return built
    ? {
        run: {
          id: start.runId,
          job: start.job,
          kind: start.kind,
          trigger: start.trigger,
          startedAt: start.startedAt,
          deadlineAt: start.deadlineAt,
          runner: start.runner,
          ...built.shape
        },
        ...(built.lens ? { lens: built.lens } : {})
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
  readonly input: DecideInput;
  readonly effects: readonly Effect[];
  readonly nextAt: string;
  readonly runner: boolean;
  readonly entries: readonly InboxEntry[];
  /** The scout lenses handed out, recorded once the book's lock is released. */
  readonly lenses: readonly string[];
}

/** A card job's card, posted after the book's lock: the closing line its claim ends with, or null when it failed. */
interface Posted {
  readonly job: string;
  readonly runId: string;
  readonly answer: string | null;
}

const postCards = (effects: readonly Effect[], byName: ReadonlyMap<string, Agreement>, now: Date): Posted[] =>
  effects.flatMap((item): Posted[] => {
    const agreement = item.kind === 'card' ? byName.get(item.job) : undefined;
    if (item.kind !== 'card' || !agreement) {
      return [];
    }
    try {
      return [{ job: item.job, runId: item.runId, answer: postRoutineCard(agreement, now) }];
    } catch (error) {
      heartbeatLog.warn(`${item.job}: its card wasn't posted, so the next tick tries again: ${String(error)}`);
      return [{ job: item.job, runId: item.runId, answer: null }];
    }
  });

const applyStatuses = async (effects: readonly Effect[]): Promise<void> => {
  const statuses = effects.flatMap((item) => (item.kind === 'status' ? [item] : []));
  if (!statuses.length) {
    return;
  }
  const roots = await cachedRoots();
  const { setStatus } = await import('@/responsibilities/write');
  statuses.forEach(({ job, status }) => {
    const result = setStatus(roots, job, status);
    if (!result.ok) {
      heartbeatLog.warn(`${job} wasn't set ${status}: ${result.errors.join('; ')}`);
    }
  });
};

// What needs no model and no lock: events consumed, statuses, cards, reports and alerts, then one more turn of the book
// to record the cards' ends, the reports' paths and the alerts sent. Returns the book as it stands after.
const applyAfter = async (locked: Locked, posted: readonly Posted[], now: Date, deps: TickDeps): Promise<JobBook> => {
  const { entries, input } = locked;
  const effects = posted.reduce<readonly Effect[]>(
    (acc, card) => (card.answer === null ? acc : cardEnded(input, locked.book, card.job, card.runId, card.answer, acc).effects),
    locked.effects
  );
  const files = new Set(effects.flatMap((item) => (item.kind === 'consume' ? item.files : [])));
  consumeEvents(entries.filter((entry) => files.has(entry.file)));
  effects.forEach((item) => {
    if (item.kind === 'log') {
      heartbeatLog.info(item.line);
    }
  });
  await applyStatuses(effects);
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
  const book =
    written.length || alerts || posted.length
      ? updateBook((current) => {
          const carded = posted.reduce(
            (next, card) =>
              card.answer === null
                ? releaseClaim(next, card.job, card.runId)
                : cardEnded(input, next, card.job, card.runId, card.answer).book,
            current
          );
          const withReports = written.reduce(
            (next, { job, runId, path }) =>
              withJob(next, job, {
                ...jobOf(next, job),
                history: jobOf(next, job).history.map((record) =>
                  record.runId === runId ? { ...record, report: path } : record
                )
              }),
            carded
          );
          const counts = dayOf(withReports, dayIn(now, TIMEZONE));
          const next = { ...withReports, day: { ...counts, notifications: counts.notifications + alerts } };
          return { next, result: next };
        })
      : locked.book;
  if (effects.some((item) => item.kind === 'dashboard')) {
    const { rebuildDashboards } = await import('@/status/html');
    await rebuildDashboards().catch((error: unknown) =>
      heartbeatLog.warn(`the dashboard didn't rebuild: ${String(error)}`)
    );
  }
  return book;
};

/** What the tick already read, so the view it writes reads neither again. */
interface ViewKnown {
  readonly loaded: readonly Loaded[];
  readonly refreshedAt: string;
}

/** The view as it stands now, from the book and the jobs' files; `tickedAt` is when it was made. */
export const viewNow = async (now: Date, tickedAt: string, known?: ViewKnown): Promise<HeartbeatView> => {
  const loaded = known?.loaded ?? loadAll(await cachedRoots());
  const book = readBook();
  const byName = new Map(agreementsIn(loaded).map((agreement) => [agreement.name, agreement]));
  return buildView({
    tickedAt,
    book,
    cards: cardsOf(loaded, now, book),
    runner: readRunner(),
    needsRunner: (job) => !kindOf(byName.get(job) ?? {}).postsCard,
    day: dayIn(now, TIMEZONE),
    refreshedAt: known?.refreshedAt ?? refreshedAtNow(),
    notesSent: notesProblem() ? 0 : notesOn(readNotes(), now).length,
    inbox: inboxCounts(),
    reportsRoot: FOLDERS.REPORTS
  });
};

const runnerSeen = (now: Date): DecideInput['runner'] => {
  const runner = readRunner();
  return runner ? { live: runnerLive(runner, now), token: runner.token, beatAt: runner.beatAt } : null;
};

/**
 * One heartbeat: read the inbox, decide, start what the live runner may run, apply what needs no model, and write the
 * book and the view. Safe to call any number of times, from cron or from the runner's tab; the book's lock serialises it.
 * Everything slow happens outside that lock: the inbox read, the sessions and tools a run is built from, and the effects.
 */
export const tick = async (seen: Seen | undefined, deps: TickDeps, now: Date = new Date()): Promise<Answer> => {
  if (!existsSync(FILES.LAYOUT)) {
    throw new Error(oldLayout());
  }
  const base = await gather(now, seen);
  const byName = new Map(base.agreements.map((agreement) => [agreement.name, agreement]));
  const first = readBook();
  const before = readView();
  // Only a tick carrying what a runner saw can start runs, so only it pays for what building one reads: the open sessions
  // and the tools. Whether it is the live runner's is judged under the lock.
  const sessions = seen ? await recentSessions() : '';
  const fingerprint = seen ? tasksFingerprint(now, sessions) : null;
  const build: BuildContext = {
    now,
    sessions,
    workspaces: seen?.workspaces ?? [],
    folders: seen?.folders ?? [],
    plugin: pluginName(),
    pluginTools: await pluginToolNames(seen !== undefined)
  };
  const entries = readInbox({ limit: INBOX_BATCH });
  const locked = updateBook((book): { next: JobBook; result: Locked } => {
    const input: DecideInput = {
      ...base,
      runner: runnerSeen(now),
      book,
      events: entries,
      tasksFingerprint: fingerprint,
      existingPaths: pathsNamed(book, seen)
    };
    const decision = decide(input);
    const started = decision.starts.reduce<{ book: JobBook; lenses: readonly string[] }>(
      (acc, start) => {
        const built = buildRun(start, byName.get(start.job), jobOf(acc.book, start.job), build);
        return built
          ? {
              book: withJob(acc.book, start.job, { ...jobOf(acc.book, start.job), run: built.run }),
              lenses: built.lens ? [...acc.lenses, built.lens] : acc.lenses
            }
          : acc;
      },
      { book: decision.book, lenses: [] }
    );
    return {
      next: started.book,
      result: {
        book: started.book,
        input,
        effects: decision.effects,
        nextAt: decision.answer.nextAt,
        runner: decision.answer.runner,
        entries,
        lenses: started.lenses
      }
    };
  });
  locked.lenses.forEach((lens) => {
    try {
      recordLens(lens, now);
    } catch (error) {
      heartbeatLog.warn(`the scout's ${lens} lens wasn't recorded as run: ${String(error)}`);
    }
  });
  const book = await applyAfter(locked, postCards(locked.effects, byName, now), now, deps);
  const view = await viewNow(now, now.toISOString(), { loaded: base.loaded, refreshedAt: base.refresh.refreshedAt });
  writeView(view);
  // The surfaces redraw from the view, never on a clock, so a change of health redraws them as a changed book does.
  if (JSON.stringify(book) !== JSON.stringify(first) || healthOf(before, now) !== healthOf(view, now)) {
    deps.redraw(FOLDERS.HOME);
  }
  const token = locked.input.runner?.token;
  return {
    runner: locked.runner,
    runs: locked.runner
      ? Object.values(locked.book.jobs).flatMap((state) => (state.run && state.run.runner === token ? [state.run] : []))
      : [],
    nextAt: locked.nextAt
  };
};
