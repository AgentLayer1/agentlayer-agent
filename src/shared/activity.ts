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

/** Prints an action's outcome; the exit code: 1 when it failed. */
export const reportAction = (result: ActionResult): number => {
  const failed = result.status === ACTION_STATUS.failed;
  (failed ? console.error : console.log)(result.line);
  return failed ? 1 : 0;
};
