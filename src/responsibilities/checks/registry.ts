import type { CheckName } from './names';
import type { Check } from './run';

/**
 * The code behind each check, loaded only when its job runs, so reading a job's file never loads a check's reach (the
 * network, GitHub, git).
 */
export const CHECKS: Readonly<Record<CheckName, Check>> = {
  ci: () => import('./ci').then(({ checkCi }) => checkCi()),
  'sync-due': () => import('./sync-due').then(({ checkSyncDue }) => checkSyncDue()),
  updates: () => import('./updates').then(({ checkUpdates }) => checkUpdates()),
  worktrees: () => import('./worktrees').then(({ checkWorktrees }) => checkWorktrees())
};
