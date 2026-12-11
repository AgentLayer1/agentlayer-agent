export const RUN_NOW = { request: 'request', onWake: 'on-wake', withBrain: 'with-brain', ownClock: 'own-clock' } as const;
export type RunNow = (typeof RUN_NOW)[keyof typeof RUN_NOW];

/**
 * What a kind of job is to the heartbeat. The rest follows from these: a queued job counts toward the home's daily runs,
 * a card job needs no runner and may skip its pilot, and a job the home agreed to reports every run and needs a review.
 */
export interface JobKind {
  readonly kind: 'agent' | 'tasks' | 'scout' | 'card' | 'brain';
  /** The heartbeat's own job, run by code the plugin ships, rather than one the home agreed to. */
  readonly builtIn: boolean;
  /** Starts by posting its card inline, with no agent. */
  readonly postsCard: boolean;
  /** Waits in the agreement jobs' queue, one at a time. */
  readonly queued: boolean;
  readonly runNow: RunNow;
}

/**
 * Every kind of job, one row each; a job's `handler` names its row, and none means `agent`. `brain` is built in: no file
 * defines it.
 */
export const KINDS = {
  agent: { kind: 'agent', builtIn: false, postsCard: false, queued: true, runNow: RUN_NOW.request },
  tasks: { kind: 'tasks', builtIn: true, postsCard: false, queued: false, runNow: RUN_NOW.onWake },
  scout: { kind: 'scout', builtIn: true, postsCard: false, queued: false, runNow: RUN_NOW.withBrain },
  card: { kind: 'card', builtIn: true, postsCard: true, queued: false, runNow: RUN_NOW.ownClock },
  brain: { kind: 'brain', builtIn: true, postsCard: false, queued: false, runNow: RUN_NOW.onWake }
} as const satisfies Record<JobKind['kind'], JobKind>;

/**
 * The row for a job, an agreement or its card, by its `handler`.
 */
export const kindOf = (job: { readonly handler?: string }): JobKind =>
  Object.values(KINDS).find((row) => row.kind === job.handler) ?? KINDS.agent;
