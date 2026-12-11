// Imports nothing, and `healthOf` reaches nothing outside its body, so the sidebar's bundle and the page's script share it.

const MINUTE_MS = 60_000;

/** A runner whose beat is older than this is gone: it beats every minute. */
export const LIVE_MS = 3 * MINUTE_MS;

/** The longest the heartbeat goes between ticks: an idle runner ticks only this often, and no cron may run. */
export const TICK_MAX_MS = 5 * MINUTE_MS;

/** A heartbeat whose last tick is older than this has stopped, and the next tick after such a gap is a wake. */
export const TICK_STALE_MS = TICK_MAX_MS + 2 * MINUTE_MS;

export const HEALTH = { live: 'live', stopped: 'stopped', off: 'off', noRunner: 'no-runner' } as const;
export type Health = (typeof HEALTH)[keyof typeof HEALTH];

/** As much of the view as its health reads. */
export interface HealthInput {
  readonly tickedAt: string;
  readonly runner: { readonly beatAt: string } | null;
  /** When the runner was turned off on purpose, until a runner ticks again. */
  readonly offAt?: string;
}

/** Whether a runner that beat at `beatAt` is still there at `now`. */
export const beating = (beatAt: string, now: Date | number): boolean => Number(now) - Date.parse(beatAt) <= LIVE_MS;

/**
 * The heartbeat's health, derived the same way by every reader: off with no view (or one no tick wrote), or once the
 * runner was turned off and nothing ticked a minute later; stopped once its last tick is `TICK_STALE_MS` old; no runner
 * while it ticks without a live runner tab; live otherwise.
 */
export const healthOf = (view: HealthInput | null, now: Date | number): Health => {
  // The same numbers as LIVE_MS and TICK_STALE_MS, written here so the function stands alone; a test holds them equal.
  const minute = 60_000;
  const beatMs = 3 * minute;
  const tickMs = 7 * minute;
  const nowMs = Number(now);
  if (!view?.tickedAt) {
    return 'off';
  }
  const tickedMs = Date.parse(view.tickedAt);
  const stale = !(nowMs - tickedMs <= tickMs);
  if (view.offAt && (stale || tickedMs - Date.parse(view.offAt) < minute)) {
    return 'off';
  }
  if (stale) {
    return 'stopped';
  }
  return view.runner && nowMs - Date.parse(view.runner.beatAt) <= beatMs ? 'live' : 'no-runner';
};
