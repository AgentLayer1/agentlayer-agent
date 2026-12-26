import { extname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readRecentFiles, stemOf, type RecentFile } from './recent';
import type {
  HeartbeatState,
  HomeEntry,
  PinItem,
  PinTarget,
  ProjectCard,
  RecentItem,
  ReportItem,
  ResponsibilityItem,
  TaskItem
} from './data';
import { FOLDERS, homeLauncher } from '@/config';
import { NEEDS_CLAUDE, readRunner, readView, type HeartbeatView } from '@/heartbeat/view';
import { EMPTY_NOTES, readNotes, type NoteLedger } from '@/notes/ledger';
import { openNotes } from '@/notes/rules';
import { EMPTY_LEDGER, readProposalLedger, type ProposalLedger } from '@/proposals/ledger';
import { subjectsIn } from '@/messages/subject';
import { proposalCards } from '@/proposals/rules';
import { reportKind } from '@/reports/kinds';
import { kindOf, RUN_NOW } from '@/responsibilities/kinds';
import { cachedRootsSync } from '@/responsibilities/load';
import { gatherCards, withoutReplaced } from '@/responsibilities/status';
import type { ResponsibilityCard } from '@/responsibilities/view';
import { cliFor, pluginName } from '@/shared/naming';
import type { Work, WorkProject, WorkReport } from '@/work/model';
import { taskOrderById } from '@/work/order';
import { byLastUpdate, goalsView, lastUpdate, live, projectLoad } from '@/work/views';
import { DEFAULT_EVERY_MINUTES, HEALTH, healthOf, type RunnerLock } from '../../../mods/heartbeat/contract';
import { GROUP, STANDING_OF } from '../../../mods/shared/lanes';

// Enough for a few weeks of reports while keeping the feed small; the dashboard lists them all.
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
  return { title, kind, ...lastUpdate(report), status, target: targetOf(home, path) };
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

// A heartbeat job with no clock of its own runs on the runner's interval, or beside the brain refresh.
const cadenceOf = (card: ResponsibilityCard, every: number): string | undefined => {
  const { runNow } = kindOf(card);
  return runNow === RUN_NOW.onWake ? `every ${every}m` : runNow === RUN_NOW.withBrain ? 'with each refresh' : undefined;
};

// Every job but the retired, which stay on the dashboard.
const responsibilityItems = (
  home: string,
  cards: readonly ResponsibilityCard[],
  every: number,
  checksOnly: boolean
): ResponsibilityItem[] =>
  cards
    .filter((card) => card.group !== GROUP.retired)
    .map((card) => {
      const needsClaude = checksOnly && !kindOf(card).postsCard && STANDING_OF[card.group] === 'on';
      const cadence = needsClaude ? undefined : cadenceOf(card, every);
      return {
        name: card.name,
        title: card.title,
        ...(card.category ? { category: card.category } : {}),
        group: card.group,
        line: needsClaude ? NEEDS_CLAUDE : card.line,
        ...(needsClaude ? { needsClaude } : {}),
        ...(card.nextDueAt && !needsClaude ? { nextDueAt: card.nextDueAt } : {}),
        ...(card.lastRunAt ? { lastRunAt: card.lastRunAt } : {}),
        owns: card.owns ?? '',
        schedule: card.scheduleText || card.schedule || '',
        isHeartbeatJob: kindOf(card).runNow !== RUN_NOW.request,
        ...(cadence ? { cadence } : {}),
        isPaused: card.group === GROUP.paused,
        ...homeFileOf(home, card)
      };
    });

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
      project,
      date,
      time,
      target: targetOf(home, path)
    };
  });
};

const heartbeatStateOf = (view: HeartbeatView | null, runner: RunnerLock | null, now: Date): HeartbeatState => ({
  // A tab that exited since the last tick let go of its lock at once, and the next tick may be minutes away: with no
  // lock at this write, there is no runner, whatever that tick saw.
  health: healthOf(view && runner === null ? { ...view, runner: null } : view, now),
  beatAt: runner?.beatAt ?? ''
});

/** What the sidebar shows of the home at `home`, its feed's data. */
export const sidebarEntry = (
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
      ({ id, title, project, status, priority, due, path }): TaskItem => ({
        id,
        title,
        project,
        status,
        priority,
        due,
        path: join(home, path)
      })
    );
  const aboutOf = subjectsIn(work.tasks);
  const card = (project: WorkProject): ProjectCard => {
    const { active, open, blocked, done } = projectLoad(work, project);
    return {
      slug: project.slug,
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
    proposals: proposalCards(proposals, aboutOf),
    notes: openNotes(notes, now).map((note) => {
      const { id, title, body, next, sources, at, laterUntil } = note;
      const about = aboutOf(note);
      return { id, title, body, next, sources, ...(about ? { about } : {}), at, laterUntil };
    }),
    responsibilities: responsibilityItems(
      home,
      responsibilities,
      heartbeat?.every ?? DEFAULT_EVERY_MINUTES,
      heartbeatState.health === HEALTH.checks
    ),
    folder: fileUrl(home),
    heartbeatState,
    cli: cliFor(home),
    launcher: homeLauncher(home),
    home,
    plugin: pluginName()
  };
};
