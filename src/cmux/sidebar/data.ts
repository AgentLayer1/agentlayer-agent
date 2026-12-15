import type { Health } from '../../../mods/heartbeat/contract';
import type { Group } from '../../../mods/shared/lanes';

/**
 * The entry format's version. A sidebar shows an entry with another schema as "update this agent".
 */
export const SCHEMA = 14;

export interface TaskItem {
  id: string;
  title: string;
  /**
   * The slug of the project it belongs to.
   */
  project: string;
  status: string;
  priority: string;
  /**
   * `YYYY-MM-DD`, or `''` when the task has no due date. The sidebar words it against today's date.
   */
  due: string;
  /**
   * Entries in the task's thread, as the dashboard counts them.
   */
  comments: number;
  /**
   * Absolute path of the task file.
   */
  path: string;
}

/**
 * Where a pin opens: an HTML page in a browser tab, anything else as a file.
 */
export type PinTarget = { kind: 'page'; url: string } | { kind: 'file'; path: string };

export interface PinItem {
  title: string;
  icon: string;
  target: PinTarget;
}

export interface ProjectCard {
  slug: string;
  hue: number;
  active: number;
  open: number;
  blocked: number;
  done: number;
  /**
   * `file://` URL of the project's own roadmap.html, or `null` when it has none.
   */
  roadmap: string | null;
  /**
   * `file://` URL of the project's own dashboard.html, or `null` when it has none.
   */
  dashboard?: string | null;
  /**
   * The pins in the project README.
   */
  pins: PinItem[];
  /**
   * `file://` URL of the project's folder, for its card's Finder button; absent in an older entry.
   */
  folder?: string;
}

export interface ReportItem {
  title: string;
  /**
   * The skill that wrote it, or its folder when no skill is recorded.
   */
  kind: string;
  /**
   * The hue the dashboard gives `kind`'s chip.
   */
  hue: number;
  /**
   * `YYYY-MM-DD` and `HH:MM`; the sidebar words the day against today.
   */
  date: string;
  time: string;
  /**
   * clean, findings, critical or draft; '' when the report has none.
   */
  status: string;
  target: PinTarget;
}

/**
 * A file in the home that changed lately: a task, a report, a project page, a knowledge article.
 */
export interface RecentItem {
  title: string;
  /**
   * What sort of file it is (`task`, `roadmap`, a report's kind), and the hue its chip takes.
   */
  kind: string;
  hue: number;
  /**
   * The slug of the project it sits in, '' when none.
   */
  project: string;
  /**
   * `YYYY-MM-DD` and `HH:MM` it last changed; the sidebar words the day against today.
   */
  date: string;
  time: string;
  target: PinTarget;
}

export interface GoalItem {
  /**
   * Its place in its block, from 1.
   */
  number: number;
  /**
   * A quarter (`Q4`) on a yearly goal, '' otherwise.
   */
  label: string;
  /**
   * The quarter's score, ✅ ❌ 🟡 or ↪, '' when unscored.
   */
  mark: string;
  title: string;
  /**
   * What counts as done, '' when the goal doesn't say.
   */
  check: string;
  detail: string;
  /**
   * The slug of the project the goal's title opened with (`acme-app: …`), which the title then drops; '' when none.
   */
  project: string;
}

export interface GoalBlockItem {
  horizon: 'day' | 'week' | 'month' | 'year';
  /**
   * The day a daily block is for, or the Monday a weekly one starts; '' otherwise.
   */
  date: string;
  /**
   * The month a monthly block names (`November 2026`), '' otherwise.
   */
  caption: string;
  goals: GoalItem[];
  /**
   * The block's other lines: what its intro says beyond the caption, then what follows the goals.
   */
  notes: string[];
}

export interface GoalsItem {
  /**
   * The year's theme, as the yearly block's intro names it (`2026 theme: …`).
   */
  theme: { label: string; text: string } | null;
  blocks: GoalBlockItem[];
}

export interface NoteItem {
  id: string;
  title: string;
  body: string;
  next: string;
  sources: string[];
  /**
   * When it went out, an ISO time with an offset.
   */
  at: string;
  /**
   * When a note put off with Later shows again, an ISO time with an offset; '' when it shows now.
   */
  laterUntil: string;
  /**
   * The folder the next step works in, and the workspace the agent picked for it; '' when none was named.
   */
  folder: string;
  workspace: string;
}

/**
 * One ongoing job the heartbeat runs, as the sidebar draws it: the same lane, line and times as the dashboard.
 */
export interface ResponsibilityItem {
  name: string;
  title: string;
  /** What it's about, in a word (`engineering`, `brain`…); absent when its file names none. */
  category?: string;
  group: Group;
  /** Where it stands, in a line, with when that began. */
  line: string;
  since?: string;
  /** ISO times, read in this Mac's own zone. */
  nextDueAt?: string;
  lastRunAt?: string;
  owns: string;
  schedule: string;
  /** A job the heartbeat runs on its own: it has no Run now. */
  isHeartbeatJob: boolean;
  /** When a heartbeat job with no clock of its own runs, in a word or two: `every 55m`, `with each refresh`. */
  cadence?: string;
  /** The home's own file for it, a path; absent for a job only a plugin ships, which the home never edits in place. */
  file?: string;
  isPaused: boolean;
}

/**
 * A proposal as the sidebar shows it: never its prompt, which stays in the home.
 */
export interface ProposalItem {
  id: string;
  title: string;
  /**
   * What happened that made the agent propose it.
   */
  trigger: string;
  /**
   * The source's own words, '' when none help.
   */
  quote: string;
  detail: string;
  /**
   * What the session may touch.
   */
  reach: string;
  /**
   * How long it should take (`5m`).
   */
  estimate: string;
  /**
   * When it presses (`due Sat`), '' when nothing does.
   */
  due: string;
  /**
   * The folder the work lives in, and the title of the workspace the agent picked for it; '' when none was named.
   */
  folder?: string;
  workspace?: string;
  /**
   * The responsibility whose run proposed it, its badge; '' or absent when a session did.
   */
  responsibility?: string;
  /**
   * When a proposal put off with Later shows again, an ISO time with an offset; '' when it shows now.
   */
  laterUntil: string;
  /**
   * When it was proposed, an ISO time with an offset.
   */
  at: string;
}

/**
 * The heartbeat as its view said when the entry was written: only what changes when the heartbeat does, never a tick's
 * own time, so the sidebar isn't rewritten every minute.
 */
export interface HeartbeatState {
  health: Health;
  /**
   * The last tick of a heartbeat that had stopped when the entry was written, an ISO time; '' otherwise.
   */
  stoppedAt: string;
  /**
   * The runner's last beat, an ISO time; '' with no runner. Absent in an entry an older plugin wrote.
   */
  beatAt?: string;
  running: { job: string; startedAt: string; deadlineAt: string }[];
  /**
   * Jobs whose model work waits for a runner.
   */
  waiting: string[];
  next: { job: string; at: string }[];
  /**
   * The minutes between the interval's runs while the home is in use: the runner's, else the default a new one takes.
   */
  every: number;
}

/**
 * Where a tab sits in cmux: the home's runner tab, or its console.
 */
export interface HeartbeatPlace {
  surfaceId: string;
  workspaceId: string;
  /**
   * The runner's Claude session, as cmux names its agent; another session started in the same tab is not the runner.
   * Absent for a console, and in an entry an older plugin wrote.
   */
  session?: string;
}

/** One action taken on a card or a job, and how it went, as the plugin recorded it. */
export interface ActivityItem {
  at: string;
  /** `start`, `later`, `dismiss`, `run`, `pause`, `resume` or `clear`. */
  verb: string;
  /** The card's id or the job's name the action was on. */
  target: string;
  status: 'applied' | 'requested' | 'unchanged' | 'failed';
  line: string;
}

/**
 * What the sidebar knows about one home, rewritten whenever its projects, tasks, pins, reports, goals or proposals
 * change.
 */
export interface HomeEntry {
  schema: number;
  /**
   * The home's folder, where a session the sidebar opens starts.
   */
  home: string;
  /**
   * The plugin's name, which prefixes its skills' slash commands.
   */
  plugin: string;
  name: string;
  emoji: string;
  /**
   * `file://` URL of the home's dashboard.html, which deep-links a page by its hash.
   */
  dashboard: string;
  /**
   * `file://` URL of the home's roadmap.html, or `null` when it has none.
   */
  roadmap: string | null;
  projects: ProjectCard[];
  /**
   * Every live task by priority, then due date, then the most recently updated; a project's card shows its own.
   */
  tasks: TaskItem[];
  /**
   * The home's own pins (reports/pinned.md); each project's ride on its card.
   */
  pins: PinItem[];
  /**
   * The newest reports, at most REPORT_LIMIT of them.
   */
  reports: ReportItem[];
  /**
   * How many older reports were left out, which the dashboard still lists.
   */
  olderReports: number;
  /**
   * The files changed lately, newest first; absent in an entry an older plugin wrote.
   */
  recent?: RecentItem[];
  goals: GoalsItem;
  /**
   * What the open tasks add up to, as sync or the heartbeat last wrote it in TASKS.md; null when none is written.
   */
  tasksSummary: { text: string; writtenAt: string } | null;
  /**
   * Every proposal still to decide, oldest first, those put off included; the sidebar hides those against its clock.
   */
  proposals: ProposalItem[];
  /**
   * The notes still waiting on the operator, newest first; absent in an entry an older plugin wrote.
   */
  notes?: NoteItem[];
  /**
   * The responsibilities on duty or paused, in lane order (what needs the operator first); absent in an older entry.
   */
  responsibilities?: ResponsibilityItem[];
  /**
   * `file://` URL of the home, for the Finder button on Sessions; absent in an older entry.
   */
  folder?: string;
  heartbeat: HeartbeatPlace | null;
  heartbeatState: HeartbeatState;
  /**
   * What a button with no console and no workspace to open one in copies for a terminal, before its verb: the CLI,
   * pointed at this home.
   */
  cli: string;
  /**
   * The home's console, where the buttons send their lines while it runs; null with none. Absent in an entry an older plugin wrote.
   */
  console?: HeartbeatPlace | null;
  /**
   * The command a new console pane runs: cmux runs it in place of a shell, so none is left when it closes.
   */
  consoleCommand?: string;
  /** The newest actions taken on this home's cards and jobs, newest first. */
  activity?: ActivityItem[];
  /**
   * What starts Claude in this home: `agent` when it bills its own subscription, else `claude`.
   */
  launcher: 'agent' | 'claude';
  /**
   * The code checkouts this home works in, which mark a workspace opened there as this agent's. Absent in an entry an
   * older plugin wrote.
   */
  codeFolders?: string[];
}

export interface StartPage {
  tab: 'sessions' | 'projects' | 'reports' | 'recent';
  /**
   * Projects opens on the goals instead of the projects.
   */
  goals?: boolean;
  /**
   * Cards that start open: `tasks` for the Tasks card, or a project's slug.
   */
  expanded?: string[];
}

export interface SidebarData {
  /**
   * Keyed by the home's absolute path.
   */
  homes: Record<string, HomeEntry>;
  /**
   * The page to open on; only a preview sets it, so a screenshot can show any page. Absent, Sessions.
   */
  open?: StartPage;
}
