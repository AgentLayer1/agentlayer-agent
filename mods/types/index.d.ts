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

/** One tick of the heartbeat as its band shows it; repeats of one skip fold into a single event. */
export interface HeartbeatEvent {
  at: number;
  kind: 'refresh' | 'notes' | 'skip' | 'stopped' | 'responsibility';
  /** For a responsibility: running, or how its run ended (quiet, changed, waiting, needs-you, error). */
  outcome?: string;
  /** A run's closing line, a skip's reason, or what stopped. */
  text: string;
  /** For a scouting run, how many notes it sent. */
  sent?: number;
  /** How many skips this one stands for, and when the first was; absent for one. */
  count?: number;
  since?: number;
}

/** The heartbeat session's own bookkeeping, and the token it is the heartbeat by. */
export interface HeartbeatClock {
  owner: string;
  /** Set while this process is the home's heartbeat, which is when its band shows. */
  isHeartbeat?: boolean;
  everyMinutes?: number;
  /** When the clock ticks next, epoch ms. */
  nextAt?: number;
  /** The home's timezone, which the band's times are read in. */
  zone?: string;
  /** How many proposals showed at the last tick. */
  showing?: number;
  /** The local day the last notes went out, how many had gone out that day, and the day's cap. */
  notesDay?: string;
  notesSent?: number;
  notesCap?: number;
  /** How many notes the scouting run under way has sent so far. */
  notesThisWake?: number;
  /** When a sync or brain refresh last ran, epoch ms; 0 when never. */
  refreshedAt?: number;
  /** Set when the last tick found a refresh due and didn't run one (the home idle, a failed one waiting out its window),
   *  so the due clock stops holding responsibilities for it. */
  refreshDeclined?: boolean;
  /** The latest ticks, newest first. */
  log?: HeartbeatEvent[];
}

/** A registered responsibility agent's rules, as `responsibility agents` gave them. */
export interface AgentRules {
  name: string;
  agentName: string;
  description: string;
  prompt: string;
  tools: string[];
  model?: string;
  omitClaudeMd: boolean;
  commands: string[];
  grants: string[];
  writeRoots: string[];
  /** Worktrees its earlier runs made and left, which a run may keep working in. */
  worktrees: string[];
  /** The heartbeat's own job it is, when it is one. */
  handler?: string;
  timeoutMinutes: number;
}

/** The responsibility run under way: one at a time. */
export interface ResponsibilityRun {
  id: string;
  name: string;
  /** The heartbeat's own job this run does (its guard and its end are code's), absent for a responsibility's. */
  profile?: 'brain' | 'scout';
  /** A responsibility file's handler, for the heartbeat's own jobs: such a run goes beside a responsibility's. */
  handler?: string;
  /** The heartbeat agent a refresh or scouting run spawned, which decides its tools. */
  agent?: string;
  /** Names from the operator's private folders the scout's outbound calls may not carry. */
  privateNames?: string[];
  /** Why a brain refresh started, as the status counted it ("2 inbox captures"). */
  why?: string;
  since: number;
  timeoutMs: number;
  /** Its own worktrees, the earlier runs' and those it makes with setup_worktree; its writes and grant-allowed commits
   *  may land there, and it may remove them. */
  worktrees: string[];
  /** The report it handed back, whole; its last line is its outcome. */
  answer?: string;
}

/** The heartbeat's responsibility runner, in session state. */
export interface RunnerState {
  /** Registered agents' rules, by engine agent type (`<plugin>:resp-<name>`). */
  agents: Record<string, AgentRules>;
  /** The runs under way, by name: one responsibility's at a time, beside the heartbeat's own. */
  runs: Record<string, ResponsibilityRun>;
  /** Every agent a run started, any depth, to the run it belongs to. */
  lineage: Record<string, string>;
  /** Runs that ended: their agents, resumed later, are refused every tool. */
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

/** One responsibility as `responsibility list --json` prints it, as far as the pane reads it. */
export interface PaneCard {
  name: string;
  title: string;
  /** A lane of `mods/shared/lanes.ts`, spelled out: this contract imports nothing. */
  group: 'needs-you' | 'error' | 'waiting' | 'running' | 'active' | 'pilot' | 'proposed' | 'paused' | 'retired' | 'invalid';
  dot: string;
  line: string;
  nextDueAt?: string;
  lastRunAt?: string;
  waitingSince?: string;
  runningSince?: string;
  owns?: string;
  doneWhen?: string;
  schedule?: string;
  scheduleText?: string;
  engage?: string;
  review?: string;
  handler?: string;
  tools: string[];
  commands: string[];
  grants: string[];
  history: { at: string; outcome: string; line: string; report?: string }[];
  files: string[];
}

/** The responsibilities pane (/heartbeat responsibilities): the cards it last read, the one shown ('' for the list), and a line it says. */
export interface ResponsibilityPane {
  card: string;
  cards: PaneCard[];
  /** The newest write in the ledger's folder when the cards were read. */
  stamp: number;
  note: string;
  /** Whether the card shows its tools, commands, grants and files. */
  details: boolean;
  /** The line that says whether a heartbeat runs these. */
  beat: string;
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
      heartbeat: HeartbeatClock;
      heartbeatRedraw: number;
      responsibilities: RunnerState;
      responsibilityPane: ResponsibilityPane;
      needsSetup: boolean;
      taskCard: TaskCard | null;
    };
  }
}
