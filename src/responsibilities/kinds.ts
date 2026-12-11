export const RUN_NOW = { request: 'request', onWake: 'on-wake', withBrain: 'with-brain', ownClock: 'own-clock' } as const;
export type RunNow = (typeof RUN_NOW)[keyof typeof RUN_NOW];

export const REPORTS = { always: 'always', alarming: 'alarming' } as const;
export type Reports = (typeof REPORTS)[keyof typeof REPORTS];

/**
 * What a kind of job is to the heartbeat: how it starts, what it queues and counts against, when it reports, and the
 * rules its agreement is held to.
 */
export interface JobKind {
  readonly kind: 'agent' | 'tasks' | 'scout' | 'card' | 'brain';
  /** The heartbeat's own job, run by code the plugin ships, rather than one the home agreed to. */
  readonly builtIn: boolean;
  /** Starts by posting its card inline, with no agent. */
  readonly postsCard: boolean;
  /** Its runs need a model, so they start only in the runner's tab. */
  readonly needsRunner: boolean;
  /** Waits in the agreement jobs' queue, one at a time. */
  readonly queued: boolean;
  readonly countsTowardHomeCap: boolean;
  readonly reports: Reports;
  /** Needs a review date while active, so Resume without one goes back to pilot. */
  readonly needsReview: boolean;
  /** May move to active without a pilot. */
  readonly skipsPilot: boolean;
  readonly onHeartbeat: boolean;
  /** Its brief carries the task board, and it skips while nothing it reads has changed. */
  readonly readsTasks: boolean;
  /** Runs only while the home has notes on. */
  readonly needsNotes: boolean;
  readonly runNow: RunNow;
}

const HEARTBEAT_OWN = {
  builtIn: true,
  queued: false,
  countsTowardHomeCap: false,
  reports: REPORTS.alarming,
  needsReview: false
} as const;

/**
 * Every kind of job, one row each; a job's `handler` names its row, and none means `agent`. `brain` is built in: no file
 * defines it.
 */
export const KINDS = {
  agent: {
    kind: 'agent',
    builtIn: false,
    postsCard: false,
    needsRunner: true,
    queued: true,
    countsTowardHomeCap: true,
    reports: REPORTS.always,
    needsReview: true,
    skipsPilot: false,
    onHeartbeat: false,
    readsTasks: false,
    needsNotes: false,
    runNow: RUN_NOW.request
  },
  tasks: {
    ...HEARTBEAT_OWN,
    kind: 'tasks',
    postsCard: false,
    needsRunner: true,
    skipsPilot: false,
    onHeartbeat: true,
    readsTasks: true,
    needsNotes: false,
    runNow: RUN_NOW.onWake
  },
  scout: {
    ...HEARTBEAT_OWN,
    kind: 'scout',
    postsCard: false,
    needsRunner: true,
    skipsPilot: false,
    onHeartbeat: true,
    readsTasks: false,
    needsNotes: true,
    runNow: RUN_NOW.withBrain
  },
  card: {
    ...HEARTBEAT_OWN,
    kind: 'card',
    postsCard: true,
    needsRunner: false,
    skipsPilot: true,
    onHeartbeat: false,
    readsTasks: false,
    needsNotes: false,
    runNow: RUN_NOW.ownClock
  },
  brain: {
    ...HEARTBEAT_OWN,
    kind: 'brain',
    postsCard: false,
    needsRunner: true,
    skipsPilot: false,
    onHeartbeat: true,
    readsTasks: false,
    needsNotes: false,
    runNow: RUN_NOW.onWake
  }
} as const satisfies Record<JobKind['kind'], JobKind>;

/**
 * The row for a job, an agreement or its card, by its `handler`.
 */
export const kindOf = (job: { readonly handler?: string }): JobKind =>
  Object.values(KINDS).find((row) => row.kind === job.handler) ?? KINDS.agent;
