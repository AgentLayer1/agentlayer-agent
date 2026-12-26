import { log } from '@/shared/log';

/**
 * A way to tell the operator something now: a workstation's notification. The responsibility
 * core takes a list of these and imports none.
 */
export interface AlertAdapter {
  readonly name: string;
  readonly available: () => boolean;
  readonly deliver: (title: string, body: string) => void | Promise<void>;
}

/** Sends one alert through the first available adapter that takes it; returns its name, or null when none could. */
export const sendAlert = async (adapters: readonly AlertAdapter[], title: string, body: string): Promise<string | null> => {
  for (const adapter of adapters.filter(({ available }) => available())) {
    try {
      await adapter.deliver(title, body);
      return adapter.name;
    } catch (error) {
      log.warn(`[responsibilities] the ${adapter.name} alert failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return null;
};
