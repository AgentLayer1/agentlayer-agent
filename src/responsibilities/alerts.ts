import { log } from '@/shared/log';

/**
 * A way to tell the operator something now: a cmux notification tied to the heartbeat's tab, a macOS notification. The
 * responsibility core takes a list of these and imports none.
 */
export interface AlertAdapter {
  readonly name: string;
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
