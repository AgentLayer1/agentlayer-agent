/** The checks the plugin ships, each one a job's `check:` names; the code behind each is in `registry.ts`. */
export const CHECK_NAMES = ['sync-due', 'updates'] as const;
export type CheckName = (typeof CHECK_NAMES)[number];
