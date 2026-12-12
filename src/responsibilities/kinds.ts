export const RUN_NOW = { request: 'request', onWake: 'on-wake', withBrain: 'with-brain', ownClock: 'own-clock' } as const;
export type RunNow = (typeof RUN_NOW)[keyof typeof RUN_NOW];

/**
 * What a kind of job is to the heartbeat. The rest follows from these: a queued job counts toward the home's daily runs,
 * a card job needs no runner and may skip its pilot, and a job the home agreed to needs a review and reports what changed
 * or needs the operator.
 */
export interface JobKind {
  readonly kind: 'agent' | 'tasks' | 'scout' | 'card' | 'check' | 'brain';
  /** The heartbeat's own job, run by code the plugin ships, rather than one the home agreed to. */
  readonly builtIn: boolean;
  /** Runs inline in the tick, with no agent and no runner: posts its card, or runs its check and posts what it found. */
  readonly postsCard: boolean;
  /** Waits in the agreement jobs' queue, one at a time. */
  readonly queued: boolean;
  /** Its run's brief quotes the events that started it, so an event carrying data may target it. */
  readonly quotesEvents: boolean;
  /** Its run follows the instructions in the job's file; a kind whose code decides what runs never reads them. */
  readonly readsBody: boolean;
  readonly runNow: RunNow;
}

/**
 * Every kind of job, one row each; a job's `handler` names its row, and none means `agent`. `brain` is built in: no file
 * defines it.
 */
export const KINDS = {
  agent: { kind: 'agent', builtIn: false, postsCard: false, queued: true, quotesEvents: true, readsBody: true, runNow: RUN_NOW.request },
  tasks: { kind: 'tasks', builtIn: true, postsCard: false, queued: false, quotesEvents: true, readsBody: true, runNow: RUN_NOW.onWake },
  scout: { kind: 'scout', builtIn: true, postsCard: false, queued: false, quotesEvents: false, readsBody: false, runNow: RUN_NOW.withBrain },
  card: { kind: 'card', builtIn: true, postsCard: true, queued: false, quotesEvents: false, readsBody: false, runNow: RUN_NOW.ownClock },
  check: { kind: 'check', builtIn: true, postsCard: true, queued: false, quotesEvents: false, readsBody: false, runNow: RUN_NOW.ownClock },
  brain: { kind: 'brain', builtIn: true, postsCard: false, queued: false, quotesEvents: false, readsBody: false, runNow: RUN_NOW.onWake }
} as const satisfies Record<JobKind['kind'], JobKind>;

/**
 * The row for a job, an agreement or its card, by its `handler`.
 */
export const kindOf = (job: { readonly handler?: string }): JobKind =>
  Object.values(KINDS).find((row) => row.kind === job.handler) ?? KINDS.agent;
