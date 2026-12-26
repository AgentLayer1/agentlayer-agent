import { log } from '@/shared/log';

/** The alerts a job may name: each workstation's alert adapter takes one of these stored names, which never change. */
export const ALERT_NAMES = ['mac'] as const;
/** A stored name whose adapter is gone, and the one that stands in for it. */
export const RETIRED_ALERTS: Readonly<Record<string, AlertName>> = { cmux: 'mac' };
type AlertName = (typeof ALERT_NAMES)[number];

/**
 * A way to tell the operator something now: a workstation's notification. The responsibility
 * core takes a list of these and imports none.
 */
export interface AlertAdapter {
  readonly name: AlertName;
  readonly available: () => boolean;
  readonly deliver: (title: string, body: string) => void | Promise<void>;
}

/**
 * Sends one alert through the first available adapter, of those `wanted` names when it names any; returns which one took
 * it, or null when none could. One that fails is logged and the next is tried.
 */
export const sendAlert = async (
  adapters: readonly AlertAdapter[],
  wanted: readonly string[],
  title: string,
  body: string
): Promise<string | null> => {
  const usable = adapters.filter((adapter) => (wanted.length === 0 || wanted.includes(adapter.name)) && adapter.available());
  for (const adapter of usable) {
    try {
      await adapter.deliver(title, body);
      return adapter.name;
    } catch (error) {
      log.warn(`[responsibilities] the ${adapter.name} alert failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return null;
};
