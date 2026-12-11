// Imports nothing, so the cmux sidebar's bundle and the dashboard's page script judge health by the same rule.

/** A runner whose beat is older than this is gone; so is a heartbeat whose last tick is. */
export const LIVE_MS = 3 * 60_000;

export const HEALTH = { live: 'live', stopped: 'stopped', off: 'off', noRunner: 'no-runner' } as const;
export type Health = (typeof HEALTH)[keyof typeof HEALTH];

/** As much of the view as its health reads. */
export interface HealthInput {
  readonly tickedAt: string;
  readonly runner: { readonly beatAt: string } | null;
}

/**
 * The heartbeat's health, derived the same way by every reader: off with no view (or one no tick wrote), stopped once
 * its last tick is three minutes old, no runner while it ticks without a live runner tab, live otherwise.
 */
export const healthOf = (view: HealthInput | null, now: Date): Health => {
  if (!view?.tickedAt) {
    return HEALTH.off;
  }
  if (!(now.getTime() - Date.parse(view.tickedAt) <= LIVE_MS)) {
    return HEALTH.stopped;
  }
  return view.runner && now.getTime() - Date.parse(view.runner.beatAt) <= LIVE_MS ? HEALTH.live : HEALTH.noRunner;
};
