import type { EngineInterface, Timer } from 'claude-code';

/**
 * Calls `fn` every `ms` milliseconds until `cancel()`, each period a fresh `clock.after`. An interval from `clock.every`
 * ends for good at a period the engine refuses, and a one-minute one never fired in a live session.
 */
export function repeat($: EngineInterface, ms: number, fn: () => unknown): Timer {
  let next: Timer | undefined;
  let stopped = false;
  function arm(): void {
    next = $.clock.after(ms, () => {
      if (stopped) {
        return;
      }
      arm();
      void fn();
    });
  }
  arm();
  return {
    cancel: () => {
      stopped = true;
      next?.cancel();
    }
  };
}
