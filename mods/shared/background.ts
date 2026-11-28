/**
 * The runs this plugin started on its own as turns in the heartbeat's tab, which the brain never keeps: what they
 * produce is written by the runs themselves. The heartbeat runs them in agents of its own, outside any transcript
 * capture reads; capture recognises these in the transcripts older versions wrote.
 */
export const BACKGROUND_RUNS = {
  look: { skill: 'proposals', args: undefined },
  refresh: { skill: 'sync', args: 'brain' }
} as const;

/**
 * Skills whose exchanges the brain never keeps, whoever starts them: what they answer is throwaway, and the operator
 * keeps an answer only by capturing it.
 */
export const THROWAWAY_SKILLS = ['ask'] as const;

/** Whether a skill, named `<plugin>:<skill>` as a host records it, is one whose exchanges the brain never keeps. */
export const isThrowawaySkill = (name: string, plugin: string): boolean =>
  THROWAWAY_SKILLS.some((skill) => name === `${plugin}:${skill}`);
