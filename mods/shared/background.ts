/**
 * The runs this plugin started on its own as turns in the heartbeat's tab, which the brain never keeps: what they
 * produce is written by the runs themselves. The heartbeat runs them in agents of its own, outside any transcript
 * capture reads; capture recognises these in the transcripts older versions wrote.
 */
export const BACKGROUND_RUNS = {
  look: { skill: 'proposals', args: undefined },
  refresh: { skill: 'sync', args: 'brain' }
} as const;
