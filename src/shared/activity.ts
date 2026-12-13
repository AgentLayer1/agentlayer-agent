import { FILES } from '@/config';
import { isRecord } from '@/shared/json-block';
import { log } from '@/shared/log';
import { readJsonData, updateJson } from '@/shared/update-json';

/** How an action on a card or a job went: done, asked of the heartbeat or handed to the operator, already so, or not done. */
export const ACTION_STATUS = {
  applied: 'applied',
  requested: 'requested',
  unchanged: 'unchanged',
  failed: 'failed'
} as const;
export type ActionStatus = (typeof ACTION_STATUS)[keyof typeof ACTION_STATUS];

/** An action's outcome, as the surface that asked for it says it back. */
export interface ActionResult {
  readonly status: ActionStatus;
  readonly line: string;
}

/** One recorded action: what was asked (`decide`, `run`…), of what (a card's id, a job's name), and how it went. */
export interface Activity extends ActionResult {
  readonly at: string;
  readonly verb: string;
  readonly target: string;
}

// The sidebar shows each card's newest action for ten minutes, so that's what's kept: one per card, that long.
const KEPT_MS = 10 * 60_000;

const isStatus = (value: unknown): value is ActionStatus =>
  Object.values(ACTION_STATUS).some((status) => status === value);

const parseActivity = (data: unknown): Activity[] =>
  (isRecord(data) && Array.isArray(data.entries) ? data.entries : []).flatMap((entry: unknown) =>
    isRecord(entry) &&
    typeof entry.at === 'string' &&
    typeof entry.verb === 'string' &&
    typeof entry.target === 'string' &&
    typeof entry.line === 'string' &&
    isStatus(entry.status)
      ? [{ at: entry.at, verb: entry.verb, target: entry.target, status: entry.status, line: entry.line }]
      : []
  );

/** The newest actions first; none when nothing was recorded or the file won't read. */
export const readActivity = (): Activity[] => {
  try {
    return parseActivity(readJsonData(FILES.ACTIVITY));
  } catch {
    return [];
  }
};

/** Prints an action's outcome and records it; the exit code: 1 when it failed. */
export const reportAction = (verb: string, target: string, result: ActionResult): number => {
  const failed = result.status === ACTION_STATUS.failed;
  (failed ? console.error : console.log)(result.line);
  recordActivity({ verb, target, ...result });
  return failed ? 1 : 0;
};

/**
 * Records an action's outcome, newest first. A record that can't be written is logged and dropped: the action itself
 * already happened, so nothing is ever retried for it.
 */
export const recordActivity = (action: Omit<Activity, 'at'>, now: Date = new Date()): void => {
  try {
    updateJson(
      FILES.ACTIVITY,
      (data) => ({ entries: parseActivity(data) }),
      (current) => ({
        next: {
          entries: [
            { ...action, at: now.toISOString() },
            ...current.entries.filter(
              (entry) => entry.target !== action.target && now.getTime() - Date.parse(entry.at) < KEPT_MS
            )
          ]
        },
        result: undefined
      })
    );
  } catch (error) {
    log.warn(`the ${action.verb} on ${action.target} wasn't recorded: ${String(error)}`);
  }
};
