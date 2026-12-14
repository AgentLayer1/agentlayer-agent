export interface AgendaItem {
  id: string;
  priority: string;
  title: string;
  daysLate: number;
}

export interface TodayView {
  emoji: string;
  dateLabel: string;
  hijriLabel: string;
  overdue: AgendaItem[];
  dueToday: AgendaItem[];
  syncAgeHours: number | null;
}

export interface CompileBacklog {
  sessions: number;
  feedback: number;
  inbox: number;
}

export interface TaskHealth {
  overdue: number;
  stale: number;
  dueSoon: number;
}

export interface BrainCounts {
  staleTasks: number;
  dormantTasks: number;
  activeOld: number;
  dormantProjects: number;
  memoryLines: number;
  decisions: number;
  staleArticles: number;
  oldCaptureFiles: number;
  brokenPins: number;
  staleSurfaces: number;
  oldestWaiting: string | null;
}

export interface SyncSnapshot {
  compile: CompileBacklog | null;
  tasks: TaskHealth | null;
  brain: BrainCounts | null;
}

export interface SyncActions {
  reposUpdated: number;
  compiled: number;
  lintFixed: number;
  lintErrors: number;
  tasksClosed: number;
  tasksUpdated: number;
  threads: number;
  tasksCreated: number;
}

export interface PhaseTiming {
  phase: string;
  ms: number;
}

export interface SyncRun {
  status: 'running' | 'waiting' | 'done' | 'stopped';
  startedAt: number;
  phase: number;
  phaseStartedAt: number;
  timings: PhaseTiming[];
  actions: SyncActions;
  before: SyncSnapshot | null;
  after: SyncSnapshot | null;
  endedAt: number | null;
  /** The loop that loaded sync; the run ends with one of its turns. */
  owner: string;
  /** The loops doing the sync: the owner and every agent spawned from one of them. */
  loops: string[];
  /** A brain refresh (`sync brain`): its own phases only, kept out of the history, gone when it ends. */
  isBrain?: boolean;
}

export interface SyncHistoryEntry {
  endedAt: number;
  totalMs: number;
  after: SyncSnapshot | null;
}

/**
 * One entry the CLI's `notices` prints, mirrored from src/notices/notices.ts (a mod can't import Node code).
 */
export interface NoticeFact {
  text: string;
  tone?: 'accent' | 'warn';
}

export interface Notice {
  id: string;
  level: 'hint' | 'nudge' | 'alert';
  pinned: boolean;
  icon: string;
  label: string;
  title: string;
  facts: NoticeFact[];
  command: string;
  actionLabel: string;
}

/**
 * A notice whose command was pressed (`isStarted` false until its skill starts) or is running.
 */
export interface NoticeActing {
  id: string;
  isStarted: boolean;
  at: number;
}

/**
 * A report this conversation wrote, edited or attached, as the store keeps it.
 */
export interface SessionReport {
  title: string;
  path: string;
}

/**
 * One row of the /reports band: the page beside the card when there is one, else the card.
 */
export interface ReportRow {
  shownPath: string;
  /** Absent when it would only repeat the file name. */
  title?: string;
}

/** How a run may use the shell: not at all, its declared prefixes (plus read-only git and granted commits), or the engine's own check. */
export type Shell = 'none' | 'declared' | 'engine';

/** What the guard holds a run, and every agent it starts, to, as `heartbeat tick` hands it (src/responsibilities/rules.ts). */
export interface Policy {
  tools: string[];
  shell: Shell;
  commands: string[];
  writes: string[];
  grants: string[];
  worktrees: string[];
  /** Of `worktrees`, the operator's own checkouts setup_worktree handed back: this run's to write, never kept or removed. */
  borrowed?: string[];
  /** Set for the web scout: its calls that leave the machine carry no email and none of these names. */
  privateNames?: string[];
  answersDialogs: boolean;
  proposesAs?: string;
}

/** An agent the runner registers before spawning a run in it. */
export interface AgentDef {
  name: string;
  description: string;
  prompt: string;
  tools: string[];
  model?: string;
  omitClaudeMd?: boolean;
}

/** A job's kind, as `JobKind['kind']` in src/responsibilities/kinds.ts names it. */
export type RunKind = 'agent' | 'tasks' | 'scout' | 'card' | 'check' | 'brain';

/** One run the tick handed this runner, as far as the mod reads it: its agent, its brief until an agent took it, and its policy. */
export interface Run {
  id: string;
  job: string;
  kind: RunKind;
  deadlineAt: string;
  runner: string;
  agentId?: string;
  agent: { type: string; register?: AgentDef };
  prompt?: string;
  policy: Policy;
}

/** `heartbeat tick`'s answer (src/heartbeat/tick.ts). */
export interface Answer {
  runner: boolean;
  runs: Run[];
  nextAt: string;
  /** The job book's revision this tick's decision left. */
  revision: number;
}

/** A run's end, waiting for the next tick: its agent, why it ended, and the report it handed back. */
export interface Ended {
  agentId: string;
  reason: string;
  answer: string;
}

/** A worktree a run made, sent with each tick until the tick's answer holds it in the run's policy. */
export interface Worktree {
  agentId: string;
  path: string;
  /** setup_worktree handed back the operator's own checkout rather than making one. */
  borrowed?: true;
}

/**
 * The runner tab's own session state: the token its process runs by, what it is now, the tick's last answer, and what
 * waits for the next tick.
 */
export interface RunnerTab {
  /** The token this process is the runner by, kept across a module reload; '' before /heartbeat. */
  token: string;
  /** Whether this tab is the runner, stood down (another took the lock, or it was lost), or neither. */
  role: 'none' | 'runner' | 'stood-down';
  answer: Answer | null;
  /** When the last pulse ran, epoch ms, so the band redraws each minute. */
  pulsedAt: number;
  ends: Ended[];
  /** The report each run's agent handed back, by its agent, until its end is recorded. */
  handbacks: Record<string, string>;
  worktrees: Worktree[];
}

/** What the guard remembers of the runs' agents: each agent a run started, and the agents of runs that ended. */
export interface GuardState {
  /** An agent a run started, at any depth, to the agent of the run it belongs to. */
  lineage: Record<string, string>;
  ended: string[];
}

export interface Queue {
  pending: string[];
  isBusy: boolean;
  /** Set when a turn was stopped or failed; the next turn that ends normally resumes the queue. */
  isPaused: boolean;
}

/**
 * The /task card: one task, laid out for the row above the prompt.
 */
export interface TaskCard {
  id: string;
  title: string;
  status: string;
  priority?: string;
  project?: string;
  due?: { label: string; daysLate: number };
  /** The description's first paragraph as plain text. */
  summary?: string;
  checklist?: { done: number; total: number };
  href: string;
}

declare module 'claude-code' {
  interface PluginState {
    agentlayer: {
      syncRun: SyncRun | null;
      delivered: string[];
      manualsThisTurn: string[];
      todayBand: TodayView | null;
      sessionBand: string | null;
      reportsBand: ReportRow[] | null;
      syncTick: number;
      notices: Notice[];
      noticeActing: NoticeActing | null;
      queue: Queue;
      heartbeat: RunnerTab;
      guard: GuardState;
      needsSetup: boolean;
      taskCard: TaskCard | null;
    };
  }
}
