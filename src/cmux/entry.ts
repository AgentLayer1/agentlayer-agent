import { extname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readRunner, readView, runnerTab, type HeartbeatView } from '@/heartbeat/view';
import { EMPTY_NOTES, readNotes, type NoteLedger } from '@/notes/ledger';
import { openNotes } from '@/notes/rules';
import { EMPTY_LEDGER, readProposalLedger, type ProposalLedger } from '@/proposals/ledger';
import { proposalCards } from '@/proposals/rules';
import { reportKind } from '@/reports/kinds';
import { kindOf, RUN_NOW } from '@/responsibilities/kinds';
import { cachedRootsSync } from '@/responsibilities/load';
import { gatherCards, withoutReplaced } from '@/responsibilities/status';
import type { ResponsibilityCard } from '@/responsibilities/view';
import { DEFAULT_EVERY_MINUTES, HEALTH, healthOf, type RunnerLock } from '../../mods/heartbeat/contract';
import { GROUP } from '../../mods/shared/lanes';
import { configuredRepoPaths, FOLDERS, homeLauncher } from '@/config';
import { readActivity } from '@/shared/activity';
import { CLI_PATH, cliFor, pluginName } from '@/shared/naming';
import { shellQuoted } from '@/shared/shell-quote';
import { nameHue } from '@/shared/html';
import type { Work, WorkProject, WorkReport } from '@/work/model';
import { taskOrderById } from '@/work/order';
import { byLastUpdate, goalsView, lastUpdate, live, projectLoad } from '@/work/views';
import {
  SCHEMA,
  type HeartbeatPlace,
  type HeartbeatState,
  type HomeEntry,
  type PinItem,
  type PinTarget,
  type ProjectCard,
  type RecentItem,
  type ReportItem,
  type ResponsibilityItem,
  type TaskItem
} from './sidebar/data';
import { consolePlace } from './console-claim';
import { readRecentFiles, stemOf, type RecentFile } from './recent';

// Enough for a few weeks of reports while keeping the shared sidebar file small; the dashboard lists them all.
export const REPORT_LIMIT = 40;

// Projects at work first, then the busiest, then by name, so the same tasks always render the same bytes.
const byWork = (a: ProjectCard, b: ProjectCard): number =>
  Number(b.active > 0) - Number(a.active > 0) ||
  b.active + b.open + b.blocked - (a.active + a.open + a.blocked) ||
  a.slug.localeCompare(b.slug);

const fileUrl = (path: string): string => pathToFileURL(path).href;

const pageUrl = (home: string, page: string): string | null => (page ? fileUrl(join(home, page)) : null);

const targetOf = (home: string, path: string): PinTarget => {
  const absolute = join(home, path);
  return extname(path) === '.html' ? { kind: 'page', url: fileUrl(absolute) } : { kind: 'file', path: absolute };
};

const pinItem = (home: string, { title, icon, path }: WorkProject['pins'][number]): PinItem => ({
  title,
  icon,
  target: targetOf(home, path)
});

const reportItem = (home: string, report: WorkReport): ReportItem => {
  const kind = reportKind(report);
  const { title, status, path } = report;
  return { title, kind, hue: nameHue(kind), ...lastUpdate(report), status, target: targetOf(home, path) };
};

/**
 * What the sidebar draws of a home besides its work: the proposals waiting, the notes sent, the heartbeat, and the
 * files changed lately.
 */
export interface HomeState {
  proposals: ProposalLedger;
  notes: NoteLedger;
  heartbeat: RunnerLock | null;
  view: HeartbeatView | null;
  recent: RecentFile[];
  responsibilities: ResponsibilityCard[];
}

export const readHomeState = (): HomeState => ({
  proposals: readProposalLedger(),
  notes: readNotes(),
  heartbeat: readRunner(),
  view: readView(),
  recent: readRecentFiles(),
  responsibilities: withoutReplaced(gatherCards(cachedRootsSync()))
});

// The home's own file for a job, which the card opens; a plugin's file is the plugin's, never edited from here.
const homeFileOf = (home: string, card: ResponsibilityCard): { file?: string } => {
  const file = card.files.find((path) => path.startsWith(`${join(home, 'extensions', 'responsibilities')}${sep}`));
  return file ? { file } : {};
};

// The sidebar lists every job but the retired and the broken, which stay on the dashboard.
// A heartbeat job with no clock of its own runs on the runner's interval, or beside the brain refresh.
const cadenceOf = (card: ResponsibilityCard, every: number): string | undefined => {
  const { runNow } = kindOf(card);
  return runNow === RUN_NOW.onWake ? `every ${every}m` : runNow === RUN_NOW.withBrain ? 'with each refresh' : undefined;
};

const responsibilityItems = (home: string, cards: readonly ResponsibilityCard[], every: number): ResponsibilityItem[] =>
  cards
    .filter((card) => card.group !== GROUP.retired && card.group !== GROUP.invalid)
    .map((card) => ({
      name: card.name,
      title: card.title,
      ...(card.category ? { category: card.category } : {}),
      group: card.group,
      line: card.line,
      ...((card.waitingSince ?? card.runningSince) ? { since: card.waitingSince ?? card.runningSince } : {}),
      ...(card.nextDueAt ? { nextDueAt: card.nextDueAt } : {}),
      ...(card.lastRunAt ? { lastRunAt: card.lastRunAt } : {}),
      owns: card.owns ?? '',
      schedule: card.scheduleText || card.schedule || '',
      isHeartbeatJob: kindOf(card).runNow !== RUN_NOW.request,
      ...(cadenceOf(card, every) ? { cadence: cadenceOf(card, every) } : {}),
      isPaused: card.group === GROUP.paused,
      ...homeFileOf(home, card)
    }));

// A row shows a page over its note, and the reports index may name either one.
const recentItems = (home: string, work: Work, files: readonly RecentFile[]): RecentItem[] => {
  const tasks = new Map(work.tasks.map((task) => [task.path, task.title]));
  const reports = new Map(work.reports.map((report) => [report.path, report]));
  return files.map(({ path, kind: placed, project, date, time, title }) => {
    const report = reports.get(path) ?? reports.get(`${stemOf(path)}.md`);
    // A report keeps the kind the Reports section gives it.
    const kind = report ? reportKind(report) : placed;
    return {
      title: tasks.get(path) ?? report?.title ?? title,
      kind,
      hue: nameHue(kind),
      project,
      date,
      time,
      target: targetOf(home, path)
    };
  });
};

// The runner's cmux tab, the home card's place; null when no runner holds the lock from a cmux tab.
const heartbeatPlace = (heartbeat: RunnerLock | null): HeartbeatPlace | null => {
  const place = runnerTab(heartbeat);
  return place && heartbeat
    ? { surfaceId: place.surfaceId, workspaceId: place.workspaceId, session: heartbeat.session }
    : null;
};

// The view's health at the write, and what it says runs, waits and comes next: none of it moves with each tick.
const heartbeatStateOf = (view: HeartbeatView | null, runner: RunnerLock | null, now: Date): HeartbeatState => {
  // A tab that exited since the last tick let go of its lock at once, and the next tick may be minutes away: with no
  // lock at this write, there is no runner, whatever that tick saw.
  const health = healthOf(view && runner === null ? { ...view, runner: null } : view, now);
  return {
    health,
    stoppedAt: health === HEALTH.stopped && view ? view.tickedAt : '',
    beatAt: runner?.beatAt ?? '',
    running: (view?.running ?? []).map(({ job, startedAt, deadlineAt }) => ({ job, startedAt, deadlineAt })),
    waiting: [...(view?.waiting ?? [])],
    next: (view?.next ?? []).map(({ job, at }) => ({ job, at })),
    every: runner?.every ?? DEFAULT_EVERY_MINUTES
  };
};

/**
 * What the sidebar shows of the home at `home`: its agent, pages, each project's counts and live tasks, its pins, its
 * newest reports, the files changed lately, its goals, the proposals waiting with the heartbeat that decides them, and
 * the notes still waiting, from the last week.
 */
export const homeEntry = (
  home: string,
  work: Work,
  { proposals = EMPTY_LEDGER, notes = EMPTY_NOTES, heartbeat = null, view = null, recent = [], responsibilities = [] }: Partial<HomeState> = {},
  now: Date = new Date()
): HomeEntry => {
  // An index line without a link names a report nothing can open.
  const openable = byLastUpdate(work.reports.filter((report) => report.path !== ''));
  const tasks = live(work)
    .toSorted(taskOrderById)
    .map(
      ({ id, title, project, status, priority, due, comments, path }): TaskItem => ({
        id,
        title,
        project,
        status,
        priority,
        due,
        comments,
        path: join(home, path)
      })
    );
  const card = (project: WorkProject): ProjectCard => {
    const { active, open, blocked, done } = projectLoad(work, project);
    return {
      slug: project.slug,
      hue: project.hue,
      active,
      open,
      blocked,
      done,
      roadmap: pageUrl(home, project.roadmap),
      dashboard: pageUrl(home, project.dashboard),
      pins: project.pins.map((pin) => pinItem(home, pin)),
      // The projects folder can live outside the home, so it is placed as the work model places a project's pages.
      folder: fileUrl(join(home, relative(FOLDERS.HOME, FOLDERS.PROJECTS), project.slug))
    };
  };
  const heartbeatState = heartbeatStateOf(view, heartbeat, now);
  return {
    schema: SCHEMA,
    name: work.agent.name,
    emoji: work.agent.emoji,
    dashboard: fileUrl(join(home, 'dashboard.html')),
    roadmap: pageUrl(home, work.roadmap),
    projects: work.projects.map(card).toSorted(byWork),
    tasks,
    pins: work.pins.map((pin) => pinItem(home, pin)),
    reports: openable.slice(0, REPORT_LIMIT).map((report) => reportItem(home, report)),
    olderReports: Math.max(0, openable.length - REPORT_LIMIT),
    recent: recentItems(home, work, recent),
    goals: goalsView(work),
    tasksSummary: work.tasksSummary,
    proposals: proposalCards(proposals),
    notes: openNotes(notes, new Date()).map(({ id, title, body, next, sources, at, laterUntil, folder, workspace }) => ({
      id,
      title,
      body,
      next,
      sources,
      at,
      laterUntil,
      folder,
      workspace
    })),
    responsibilities: responsibilityItems(home, responsibilities, heartbeatState.every),
    folder: fileUrl(home),
    heartbeat: heartbeatPlace(heartbeat),
    heartbeatState,
    cli: cliFor(home),
    console: consolePlace(),
    // cmux runs a pane's command as `exec -l <command>` in a shell that read no profile, so the command is one program
    // (`env`, never a builtin) and names bun by its path: the operator's PATH isn't there.
    consoleCommand: `env AGENT_HOME=${shellQuoted(home)} ${shellQuoted(process.execPath)} ${shellQuoted(CLI_PATH)} cmux console`,
    activity: readActivity(),
    launcher: homeLauncher(home),
    codeFolders: configuredRepoPaths(),
    home,
    plugin: pluginName()
  };
};
