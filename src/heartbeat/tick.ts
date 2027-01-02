import { FILES, FOLDERS, TIMEZONE } from '@/config';
import { workRootsOf } from '@/home/work-roots';
import { effectiveSettings } from '@/home/settings-scope';
import { readLive } from '@/live/live';
import { readPublic } from '@/notes/brief';
import { nextBrief, recordLens } from '@/notes/command';
import { notesProblem, readNotes } from '@/notes/ledger';
import { capToday, notesOn, roomToday } from '@/notes/rules';
import { readProposalLedger } from '@/proposals/ledger';
import { answerLines } from '@/proposals/rules';
import { writeReport } from '@/reports/reports';
import { sendAlert, type AlertAdapter } from '@/responsibilities/alerts';
import { postRoutineCard } from '@/responsibilities/cards';
import { runCheck } from '@/responsibilities/checks/run';
import { delegationRules } from '@/responsibilities/delegation';
import { KINDS, kindOf } from '@/responsibilities/kinds';
import { dayOf, jobOf, readBook, revised, updateBook, withJob, type JobBook } from '@/responsibilities/ledger';
import { cachedRoots, loadAll } from '@/responsibilities/load';
import { SHELL, type AgentDef, type Policy, type ResponsibilityState, type Run } from '@/responsibilities/rules';
import { briefOf, runnerAgentOf, type RunEvents } from '@/responsibilities/runner';
import { loadedName, type Agreement, type Loaded } from '@/responsibilities/schema';
import { cardsOf, withoutReplaced } from '@/responsibilities/status';
import { summaryWrittenAt, tasksFingerprint, tasksSection } from '@/responsibilities/tasks';
import { recentSessions } from '@/sessions/recent';
import { agentDisplayName } from '@/shared/agent-name';
import { env } from '@/shared/env';
import { log } from '@/shared/log';
import { pluginName } from '@/shared/naming';
import { syncRunning } from '@/shared/sync-lock';
import { readTasks } from '@/work/build';
import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { brainRefreshAgent, homeLensAgent, scoutAgent } from '../../mods/heartbeat/agents';
import { ENGINE_TOOLS, searchesWeb } from '../../mods/heartbeat/beat';
import { DEFAULT_EVERY_MINUTES, healthOf, parsePromptedAt } from '../../mods/heartbeat/contract';
import { privateNames } from '../../mods/shared/private-names';
import { cardNotices } from './card-notices';
import {
  BRAIN,
  cardEnded,
  dayIn,
  causeOf,
  decide,
  isSettling,
  releaseClaim,
  type DecideInput,
  type Effect,
  type Seen,
  type Start
} from './decide';
import { consumeEvents, inboxCounts, readInbox, type InboxEntry } from './inbox';
import { refreshedAtNow, refreshNow } from './refresh';
import { addResultCards } from './results';
import { sweepCards } from './sweep';
import { addBrainCards } from './tidy';
import { buildView, isChecksOnly, readRunner, readView, runnerLive, viewRunner, writeView, type HeartbeatView } from './view';

const INBOX_BATCH = 100;
// How many of the notifications the cap counts a home sends a day (`isCapped` in decide.ts).
const DAILY_ALERTS = 10;
const heartbeatLog = log.with('heartbeat');

/** How a tick reaches the operator's surfaces: its alerts, and the redraw after the book changed. */
export interface TickDeps {
  readonly alerts: readonly AlertAdapter[];
  readonly redraw: (home: string) => void;
}

/**
 * The tick's answer to whoever called it: whether it was the live runner's, the runs for it, when to tick next, and the
 * book's revision its decision left, so a view of a later revision with work waiting tells the runner to tick again.
 */
export interface Answer {
  readonly runner: boolean;
  readonly runs: readonly Run[];
  readonly nextAt: string;
  readonly revision: number;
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
    !Array.isArray(data.agents) ||
    // The live agents decide which runs are lost, so a list holding anything but ids is refused whole.
    !data.agents.every((id: unknown) => typeof id === 'string' && id !== '')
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
    folders: strings(field('folders')),
    ...(field('slept') === true ? { slept: true } : {}),
    ...(field('noWeb') === true ? { noWeb: true } : {}),
    ...(field('off') === true ? { off: true } : {})
  };
};

// The runner's own tab counts only by the operator's prompts there, which its mod records; never by its beat.
const runnerPromptAt = (): string[] => {
  try {
    const at = parsePromptedAt(readFileSync(FILES.RUNNER_PROMPT, 'utf8'));
    return at ? [at] : [];
  } catch {
    return [];
  }
};

// The newest sign of use in the home: another session's beat, from every host's live files, or a prompt in the runner's.
export const lastUseOf = (now: Date, runnerSession: string | undefined): string | null =>
  [
    ...readLive(now)
      .filter((session) => session.sessionId !== runnerSession)
      .map((session) => session.beat),
    ...runnerPromptAt()
  ]
    .sort((first, second) => Date.parse(first) - Date.parse(second))
    .at(-1) ?? null;

type Base = Omit<DecideInput, 'book' | 'events' | 'runner' | 'checks' | 'tasksFingerprint'> & {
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
    defined: loaded.map(loadedName),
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

type RunShape = Omit<Run, keyof Start | 'id'>;

interface ScoutShape {
  readonly shape: RunShape;
  readonly lens: string;
}

/** Everything a run is built from, read before the book's lock, so building one inside it reads no file. */
interface BuildContext {
  readonly now: Date;
  readonly sessions: string;
  readonly plugin: string;
  readonly pluginTools: ReadonlySet<string>;
  /** The tasks job's own section of its brief. */
  readonly tasksSection: string;
  /** What the operator answered lately, and what the agent may do without them, for the jobs that post cards. */
  readonly answers: readonly string[];
  readonly rules: string;
  /** What a job's web search may not carry. */
  readonly privateNames: readonly string[];
  /** The scout's run, its lens picked and its brief built; null when no scout could start. */
  readonly scout: ScoutShape | null;
}

const builtInPolicy = (tools: readonly string[], overrides: Partial<Policy> = {}): Policy => ({
  tools: [...tools, ...ENGINE_TOOLS],
  shell: SHELL.none,
  commands: [],
  writes: [],
  answersDialogs: false,
  ...overrides
});

// The folders the engine shows every agent in its context, whose names the web scout may not carry out: the home's,
// those its settings grant, and those the runner's session sees from every settings source.
const workingFolders = (seen: readonly string[]): string[] => [
  ...new Set([
    FOLDERS.HOME,
    ...workRootsOf(FOLDERS.HOME, effectiveSettings(FOLDERS.HOME)),
    ...seen
  ])
];

// A job may name the agent itself, and what the operator made public.
const namesKeptIn = (seen: readonly string[]): string[] =>
  privateNames(workingFolders(seen), [basename(FOLDERS.HOME), ...Object.values(readPublic()?.facts ?? {}).flat()].join('\n'));

// A heartbeat agent as a run carries it: its type, and its whole definition for the runner to register.
const builtInAgent = (plugin: string, def: AgentDef): Run['agent'] => ({ type: `${plugin}:${def.name}`, register: def });

const agreementRun = (agreement: Agreement, state: ResponsibilityState, build: BuildContext, raised: RunEvents): RunShape => {
  const agent = runnerAgentOf(agreement, build.plugin, build.pluginTools);
  const brief = briefOf(agreement, state, build.now, build.sessions, raised, build.answers, build.rules);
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
    prompt: kindOf(agreement).kind === KINDS.tasks.kind ? `${brief}\n\n${build.tasksSection}` : brief,
    policy: {
      tools: agent.tools,
      shell: SHELL.declared,
      commands: agent.commands,
      writes: agent.writeRoots,
      ...(agent.tools.some((tool) => searchesWeb(build.plugin, tool)) ? { privateNames: build.privateNames } : {}),
      answersDialogs: true,
      proposesAs: agreement.name
    }
  };
};

// Built before the book's lock and its lens recorded after it, so the notes' lease never waits inside the book's.
const scoutRun = (now: Date, seen: Seen | undefined, plugin: string): ScoutShape | null => {
  const brief = nextBrief(now, !seen?.noWeb);
  if (!brief.prompt) {
    return null;
  }
  const agent = brief.agent === 'scout' ? scoutAgent(plugin) : homeLensAgent(plugin);
  return {
    lens: brief.lens,
    shape: {
      agent: builtInAgent(plugin, agent),
      prompt: brief.prompt,
      policy:
        brief.agent === 'scout'
          ? builtInPolicy(agent.tools, { privateNames: privateNames(workingFolders(seen?.folders ?? []), brief.prompt) })
          : builtInPolicy(agent.tools)
    }
  };
};

/**
 * The refresh agent's task: the sync skill's brain refresh, read from the skill itself.
 */
export const refreshTask = (): string =>
  [
    `Run the heartbeat's brain refresh. Read ${resolve(FOLDERS.ROOT, 'skills', 'sync', 'SKILL.md')}, then do what its "Brain refresh (\`brain\`)" section says and nothing else, reading each step it names in the file it names.`,
    `Wherever the skill names CLAUDE_PLUGIN_ROOT, it is ${FOLDERS.ROOT}. The home is ${FOLDERS.HOME}.`,
    'You run unattended: nobody can answer a question. End with the section\'s one line, and nothing after it.'
  ].join('\n\n');

const brainRun = (build: BuildContext): RunShape => {
  const agent = brainRefreshAgent(build.plugin);
  return {
    agent: builtInAgent(build.plugin, agent),
    prompt: refreshTask(),
    policy: builtInPolicy(agent.tools, { writes: [FOLDERS.HOME] })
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
    ? build.scout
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
          ...causeOf(start),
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

/**
 * A card or check job's inline run, after the book's lock: the closing line its claim ends with, or null when it failed.
 */
interface Posted {
  readonly job: string;
  readonly runId: string;
  readonly answer: string | null;
}

// Each claim runs on its own: a card whose post throws is tried again next tick, and a check ends on its own line (an
// error included) within its budget, so none holds the tick past it.
const postCards = async (
  effects: readonly Effect[],
  byName: ReadonlyMap<string, Agreement>,
  now: Date
): Promise<Posted[]> =>
  Promise.all(
    effects.flatMap((item) => {
      const agreement = item.kind === 'card' ? byName.get(item.job) : undefined;
      if (item.kind !== 'card' || !agreement) {
        return [];
      }
      const run =
        kindOf(agreement) === KINDS.check
          ? runCheck(agreement, now)
          : Promise.resolve().then(() => postRoutineCard(agreement, now));
      return [
        run.then(
          (answer): Posted => ({ job: item.job, runId: item.runId, answer }),
          (error: unknown): Posted => {
            heartbeatLog.warn(`${item.job}: its card wasn't posted, so the next tick tries again: ${String(error)}`);
            return { job: item.job, runId: item.runId, answer: null };
          }
        )
      ];
    })
  );

// Whether any job's file was changed, so the view the tick writes reads the files again.
const applyStatuses = async (effects: readonly Effect[]): Promise<boolean> => {
  const statuses = effects.flatMap((item) => (item.kind === 'status' ? [item] : []));
  if (!statuses.length) {
    return false;
  }
  const roots = await cachedRoots();
  const { setStatus } = await import('@/responsibilities/write');
  return statuses
    .map(({ job, status }) => {
      const result = setStatus(roots, job, status);
      if (!result.ok) {
        heartbeatLog.warn(`${job} wasn't set ${status}: ${result.errors.join('; ')}`);
      }
      return result.ok;
    })
    .some(Boolean);
};

/** What applying the effects left: the book as it stands after, and whether any job's file changed. */
interface Applied {
  readonly book: JobBook;
  readonly filesChanged: boolean;
}

// What needs no model and no lock: events consumed, statuses, cards, reports and alerts, then one more turn of the book
// to record the cards' ends, the reports' paths and the alerts sent.
const applyAfter = async (locked: Locked, posted: readonly Posted[], now: Date, deps: TickDeps): Promise<Applied> => {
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
  const filesChanged = await applyStatuses(effects);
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
  const spoken = effects.flatMap((item) => (item.kind === 'alert' ? [item] : []));
  const cards = cardNotices({
    before: input.book,
    after: locked.book,
    alerted: new Set(spoken.map(({ job }) => job)),
    proposals: readProposalLedger().proposals,
    nowMs: now.getTime()
  });
  const { notifications } = dayOf(locked.book, dayIn(now, TIMEZONE));
  const outgoing = [...spoken, ...cards.map((card) => ({ ...card, isCapped: true }))];
  const alerts = await outgoing.reduce<Promise<number>>(async (sent, { title, body, isCapped }) => {
    const before = await sent;
    if (isCapped && notifications + before >= DAILY_ALERTS) {
      return before;
    }
    const took = await sendAlert(deps.alerts, `${agentDisplayName()} · ${title}`, body).catch(() => null);
    return took !== null && isCapped ? before + 1 : before;
  }, Promise.resolve(0));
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
          const next = revised(current, { ...withReports, day: { ...counts, notifications: counts.notifications + alerts } });
          return { next, result: next };
        })
      : locked.book;
  // After the book, so a deck that won't take a card costs that card alone, never the tick's records.
  try {
    if (effects.some((item) => item.kind === 'sweep-cards')) {
      sweepCards(input.agreements, book, now);
    }
  } catch (error) {
    heartbeatLog.warn(`the inbox wasn't swept: ${String(error)}`);
  }
  try {
    if (effects.some((item) => item.kind === 'brain-cards')) {
      addBrainCards(now);
    }
  } catch (error) {
    heartbeatLog.warn(`the brain's cards didn't reach the inbox: ${String(error)}`);
  }
  try {
    addResultCards(
      effects.flatMap((item) => (item.kind === 'result' ? [item] : [])),
      new Map(written.map(({ runId, path }) => [runId, path])),
      now
    );
  } catch (error) {
    heartbeatLog.warn(`a run's card didn't reach the inbox: ${String(error)}`);
  }
  if (effects.some((item) => item.kind === 'dashboard')) {
    const { rebuildDashboards } = await import('@/status/html');
    await rebuildDashboards().catch((error: unknown) =>
      heartbeatLog.warn(`the dashboard didn't rebuild: ${String(error)}`)
    );
  }
  return { book, filesChanged };
};

/** What a tick hands the view it writes: when it ticked, the runner as it judged it, and what it already read. */
interface TickKnown {
  readonly tickedAt: string;
  readonly runner: HeartbeatView['runner'];
  readonly checks: boolean;
  readonly loaded: readonly Loaded[];
  readonly refreshedAt: string;
}

/**
 * The view as it stands now, from the book and the jobs' files. A tick passes what it judged; anything else (the status
 * verb, the dashboard) keeps the last tick's time and runner, so every reader judges health by one snapshot.
 */
export const viewNow = async (now: Date, known?: TickKnown): Promise<HeartbeatView> => {
  const saved = known ? null : readView();
  const notes = readNotes();
  const loaded = known?.loaded ?? loadAll(await cachedRoots());
  const book = readBook();
  const byName = new Map(agreementsIn(loaded).map((agreement) => [agreement.name, agreement]));
  const runner = known ? known.runner : (saved?.runner ?? null);
  const checks = known ? known.checks : saved?.checks === true;
  return buildView({
    tickedAt: known?.tickedAt ?? saved?.tickedAt ?? '',
    book,
    cards: withoutReplaced(cardsOf(loaded, now, book, isChecksOnly({ checks, runner, offAt: book.offAt }))),
    runner,
    checks,
    needsRunner: (job) => !kindOf(byName.get(job) ?? {}).postsCard,
    day: dayIn(now, TIMEZONE),
    refreshedAt: known?.refreshedAt ?? refreshedAtNow(),
    notes: { sent: notesOn(notes, now).length, cap: capToday(notes) },
    inbox: inboxCounts(),
    reportsRoot: FOLDERS.REPORTS
  });
};

const runnerSeen = (now: Date): DecideInput['runner'] => {
  const runner = readRunner();
  return runner ? { live: runnerLive(runner, now), token: runner.token, beatAt: runner.beatAt } : null;
};

/**
 * Marks the heartbeat off on purpose, for a caller that ticks with no runner and is about to stop; the next tick clears it.
 */
export const turnOff = async (redraw: TickDeps['redraw'], now: Date = new Date()): Promise<void> => {
  if (!existsSync(FILES.LAYOUT)) {
    throw new Error(oldLayout());
  }
  const runner = readRunner();
  if (runner && runnerLive(runner, now)) {
    throw new Error(`${runner.title} holds the heartbeat; turn it off there.`);
  }
  updateBook((book) => ({ next: { ...book, offAt: now.toISOString() }, result: undefined }));
  writeView(await viewNow(now));
  redraw(FOLDERS.HOME);
};

/**
 * One heartbeat: read the inbox, decide, start what the live runner may run, apply what needs no model, and write the
 * book and the view. Safe to call any number of times, from cron or from the runner's tab; the book's lock serialises it.
 * `checks` says the caller runs only checks on purpose. Everything slow happens outside that lock: the inbox read,
 * everything a run is built from, and the effects. Inside it, besides the book, only the runner lock is read, so the
 * decision judges the runner as it stands under the book's lock.
 */
export const tick = async (seen: Seen | undefined, deps: TickDeps, now: Date = new Date(), checks = false): Promise<Answer> => {
  if (!existsSync(FILES.LAYOUT)) {
    throw new Error(oldLayout());
  }
  const base = await gather(now, seen);
  const byName = new Map(base.agreements.map((agreement) => [agreement.name, agreement]));
  const first = readBook();
  const before = readView();
  // Only a tick carrying what a runner saw, of a machine that didn't just sleep, can start runs, so only it pays for what
  // building one reads: the tools, the tasks summary and the scout's brief. Whether it is the live runner's is judged under
  // the lock.
  const mayStart = seen !== undefined && !seen.slept;
  const sessions = seen ? await recentSessions() : '';
  const writtenAt = seen ? summaryWrittenAt() : '';
  const tasks = seen ? readTasks().tasks : [];
  const plugin = pluginName();
  const scouts =
    mayStart && base.notes.on && base.notes.room > 0 && base.agreements.some((agreement) => kindOf(agreement).kind === KINDS.scout.kind);
  const build: BuildContext = {
    now,
    sessions,
    plugin,
    pluginTools: await pluginToolNames(mayStart),
    tasksSection: mayStart ? tasksSection(now, writtenAt, tasks) : '',
    answers: mayStart ? answerLines(readProposalLedger(), now) : [],
    rules: mayStart ? delegationRules() : '',
    privateNames: mayStart ? namesKeptIn(seen?.folders ?? []) : [],
    scout: scouts ? scoutRun(now, seen, plugin) : null
  };
  const fingerprint = seen ? tasksFingerprint(now, sessions, writtenAt, tasks) : null;
  const entries = readInbox({ limit: INBOX_BATCH });
  const locked = updateBook((book): { next: JobBook; result: Locked } => {
    const input: DecideInput = {
      ...base,
      runner: runnerSeen(now),
      checks,
      book,
      events: entries,
      tasksFingerprint: fingerprint
    };
    const decision = decide(input);
    const started = decision.starts.reduce<{ book: JobBook; lenses: readonly string[] }>(
      (acc, start) => {
        const built = buildRun(start, byName.get(start.job), jobOf(acc.book, start.job), build);
        if (!built) {
          heartbeatLog.warn(`started ${start.job} but built no run for it, so this start was dropped`);
          return acc;
        }
        return {
          book: withJob(acc.book, start.job, { ...jobOf(acc.book, start.job), run: built.run }),
          lenses: built.lens ? [...acc.lenses, built.lens] : acc.lenses
        };
      },
      { book: decision.book, lenses: [] }
    );
    const next = revised(book, started.book);
    return {
      next,
      result: {
        book: next,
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
  const { book, filesChanged } = await applyAfter(locked, await postCards(locked.effects, byName, now), now, deps);
  const tickedAt = now.toISOString();
  const view = await viewNow(now, {
    tickedAt,
    runner: viewRunner(readRunner(), tickedAt),
    checks,
    loaded: filesChanged ? loadAll(await cachedRoots()) : base.loaded,
    refreshedAt: base.refresh.refreshedAt
  });
  writeView(view);
  // The surfaces redraw from the view, never on a clock: a changed book, a change of health, or a new runner tab, which
  // moves the home while it stays live.
  if (
    book.revision !== first.revision ||
    healthOf(before, now) !== healthOf(view, now) ||
    before?.runner?.session !== view.runner?.session
  ) {
    deps.redraw(FOLDERS.HOME);
  }
  const token = locked.input.runner?.token;
  const runs = Object.values(locked.book.jobs).flatMap(({ run }) => (run && run.runner === token ? [run] : []));
  // While settling a run goes back without its prompt, so the runner starts none that still waits for its agent.
  const settling = isSettling(locked.book);
  return {
    runner: locked.runner,
    runs: locked.runner ? runs.map((run) => (settling ? { ...run, prompt: undefined } : run)) : [],
    nextAt: locked.nextAt,
    revision: locked.book.revision
  };
};
