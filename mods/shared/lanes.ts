// Pure data that imports nothing: the mods, the CLI, the dashboard and the cmux sidebar's bundle all read it, and the
// engine loads a mod's imports only from inside mods/.

/** The lanes every surface shows, in the order they're shown: what needs the operator first, what's quiet last. */
export const GROUP = {
  needsYou: 'needs-you',
  error: 'error',
  waiting: 'waiting',
  running: 'running',
  active: 'active',
  pilot: 'pilot',
  proposed: 'proposed',
  paused: 'paused',
  retired: 'retired',
  invalid: 'invalid'
} as const;
export type Group = (typeof GROUP)[keyof typeof GROUP];

export const LANE_ORDER: readonly Group[] = Object.values(GROUP);

export const DOT: Readonly<Record<Group, string>> = {
  'needs-you': '●',
  error: '✗',
  waiting: '◌',
  running: '◉',
  active: '✓',
  pilot: '✓',
  proposed: '○',
  paused: '⏸',
  retired: '–',
  invalid: '!'
};

/** Each lane in a word or two, for a badge or a heading. */
export const LANE_LABEL: Readonly<Record<Group, string>> = {
  'needs-you': 'Needs you',
  error: 'Error',
  waiting: 'Waiting',
  running: 'Running',
  active: 'Active',
  pilot: 'Pilot',
  proposed: 'Proposed',
  paused: 'Paused',
  retired: 'Retired',
  invalid: 'Invalid'
};

/** The lanes where a job runs on its own: the dashboard's Now, the sidebar's whole list with paused. */
export const RUNNING_LANES: readonly Group[] = [GROUP.needsYou, GROUP.error, GROUP.waiting, GROUP.running, GROUP.active, GROUP.pilot];

/** What a lane asks of the operator, which each surface draws in its own palette, so all of them agree. */
export type Tone = 'bad' | 'warn' | 'run' | 'good' | 'quiet';

export const LANE_TONE: Readonly<Record<Group, Tone>> = {
  'needs-you': 'bad',
  error: 'bad',
  invalid: 'bad',
  waiting: 'warn',
  running: 'run',
  active: 'good',
  pilot: 'good',
  proposed: 'quiet',
  paused: 'quiet',
  retired: 'quiet'
};
