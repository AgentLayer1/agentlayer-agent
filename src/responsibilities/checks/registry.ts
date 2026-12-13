import type { Check } from './run';

/**
 * The checks the plugin ships, each named by the job that runs it, with the code behind each loaded only when its job
 * runs, so reading a job's file never loads a check's reach (the network, GitHub, git).
 */
export const CHECKS = {
  ci: () => import('./ci').then(({ checkCi }) => checkCi()),
  'sync-due': () => import('./sync-due').then(({ checkSyncDue }) => checkSyncDue()),
  updates: () => import('./updates').then(({ checkUpdates }) => checkUpdates()),
  worktrees: () => import('./worktrees').then(({ checkWorktrees }) => checkWorktrees())
} as const satisfies Readonly<Record<string, Check>>;

export type CheckName = keyof typeof CHECKS;

export const isCheckName = (name: string): name is CheckName => Object.hasOwn(CHECKS, name);
