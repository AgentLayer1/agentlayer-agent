/**
 * The runs the brain never keeps. The heartbeat's runs (its old look, the brain refresh, a responsibility) are the plugin's own work, unkept only when the
 * plugin started them; the heartbeat now runs them in agents of their own, and capture recognises the turns older
 * versions wrote. An ask is throwaway whoever starts it: its answer is kept only by capturing it, and a session that
 * opens with one keeps nothing.
 */
export const UNKEPT_RUNS = [
  { skill: 'proposals', args: undefined, throwaway: false },
  { skill: 'sync', args: 'brain', throwaway: false },
  { skill: 'ask', args: undefined, throwaway: true }
] as const;

export type UnkeptRun = (typeof UNKEPT_RUNS)[number];

/** Whether a skill, named `<plugin>:<skill>` as a host records it, is throwaway whoever runs it. */
export const isThrowawaySkill = (name: string, plugin: string): boolean =>
  UNKEPT_RUNS.some((run) => run.throwaway && name === `${plugin}:${run.skill}`);
