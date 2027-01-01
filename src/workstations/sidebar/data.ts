import type { StartCommand } from '@/hosts/contract';
import type { Health } from '../../../mods/heartbeat/contract';
import type { Group } from '../../../mods/shared/lanes';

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
  dashboard: string | null;
  /**
   * The pins in the project README.
   */
  pins: PinItem[];
  /**
   * `file://` URL of the project's folder, for its card's Finder button.
   */
  folder: string;
}

export interface ReportItem {
  title: string;
  /**
   * The skill that wrote it, or its folder when no skill is recorded.
   */
  kind: string;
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
   * What sort of file it is: `task`, `roadmap`, a report's kind.
   */
  kind: string;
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

/** A piece of work in progress, in a line: where it stands and what comes next. */
export interface ThreadItem {
  title: string;
  state: string;
  next: string;
  tasks: readonly string[];
}

export interface NoteItem {
  id: string;
  title: string;
  body: string;
  next: string;
  sources: string[];
  /**
   * The task or pull request it is about, so what's about the same one shows as one item; absent with neither.
   */
  about?: string;
  /**
   * When it went out, an ISO time with an offset.
   */
  at: string;
  /**
   * When a note put off with Later shows again, an ISO time with an offset; '' when it shows now.
   */
  laterUntil: string;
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
  /** Where it stands, in a line. */
  line: string;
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
  /** Its work needs a model and the heartbeat runs only checks, so it never comes due and has no Run now. */
  needsAi?: true;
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
   * The folder the work lives in; '' when none was named.
   */
  folder?: string;
  /**
   * The responsibility whose run proposed it, its badge; '' or absent when a session did.
   */
  responsibility?: string;
  /**
   * Whether its main button closes its task instead of starting a session.
   */
  closesTask?: true;
  /**
   * A finished draft it starts from, HOME-relative; absent when there is none.
   */
  draft?: string;
  /**
   * The draft's own text, ready to copy; absent when it is too long for a card.
   */
  draftText?: string;
  /**
   * The answers it offers when its title is a question, each with what choosing it does; absent on any other card.
   */
  options?: { label: string; does: string }[];
  /**
   * The answer its maker would choose, from 1.
   */
  pick?: number;
  /**
   * The task or pull request it is about, as a note's.
   */
  about?: string;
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
 * own time, so the feed isn't rewritten every minute.
 */
export interface HeartbeatState {
  health: Health;
  /**
   * The runner's last beat, an ISO time; '' with no runner.
   */
  beatAt: string;
}

/**
 * What the sidebar knows about one home, rewritten whenever its projects, tasks, pins, reports, goals or proposals
 * change.
 */
export interface HomeEntry {
  /**
   * The home's folder, where a session the sidebar opens starts.
   */
  home: string;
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
   * The files changed lately, newest first.
   */
  recent: RecentItem[];
  goals: GoalsItem;
  /**
   * The work in progress, as the brain's Active Threads has it.
   */
  threads: readonly ThreadItem[];
  /**
   * Every proposal still to decide, oldest first, those put off included; the sidebar hides those against its clock.
   */
  proposals: ProposalItem[];
  /**
   * The notes still waiting on the operator, newest first.
   */
  notes: NoteItem[];
  /**
   * The responsibilities on duty or paused, in lane order (what needs the operator first).
   */
  responsibilities: ResponsibilityItem[];
  /**
   * `file://` URL of the home, for its Finder button.
   */
  folder: string;
  heartbeatState: HeartbeatState;
  /**
   * What a button copies for a terminal, before its verb, outside the app: the CLI, pointed at this home.
   */
  cli: string;
  /**
   * What starts a session in this home, in the host the operator chose.
   */
  launcher: StartCommand;
  /**
   * What that host writes before one of the plugin's skills, such as `/agentlayer:`.
   */
  skill: string;
}
