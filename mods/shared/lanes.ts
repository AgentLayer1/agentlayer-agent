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

/** The lanes where a job runs on its own: the dashboard's Now, the sidebar's whole list with paused. */
export const RUNNING_LANES: readonly Group[] = [GROUP.needsYou, GROUP.error, GROUP.waiting, GROUP.running, GROUP.active, GROUP.pilot];

/**
 * Where a job stands, the only groups a surface shows: what needs the operator, what's on, what's off. The lane underneath
 * stays the code's, and says the rest on the job's own row (`LANE_DETAIL`).
 */
export type Standing = 'needs-you' | 'on' | 'off';
export const STANDINGS: readonly Standing[] = ['needs-you', 'on', 'off'];
export const STANDING_LABEL: Readonly<Record<Standing, string>> = { 'needs-you': 'Needs you', on: 'On', off: 'Off' };
export const STANDING_OF: Readonly<Record<Group, Standing>> = {
  'needs-you': 'needs-you',
  error: 'needs-you',
  invalid: 'needs-you',
  waiting: 'on',
  running: 'on',
  active: 'on',
  pilot: 'on',
  proposed: 'off',
  paused: 'off',
  retired: 'off'
};

/** What a job's row adds to its standing, in a word or two: nothing for one simply on, or one that asked for the operator. */
export const LANE_DETAIL: Readonly<Record<Group, string>> = {
  'needs-you': '',
  error: 'failed',
  invalid: 'file won’t load',
  waiting: 'waiting',
  running: 'running',
  active: '',
  pilot: 'pilot',
  proposed: 'available',
  paused: 'paused',
  retired: 'retired'
};

/** What a lane asks of the operator, which each surface draws in its own palette, so all of them agree. */
export type Tone = 'bad' | 'warn' | 'calm' | 'good' | 'quiet';

// Running is the one lane that moves, so it gets the bright tone; a job on duty and waiting its turn stays calm.
export const LANE_TONE: Readonly<Record<Group, Tone>> = {
  'needs-you': 'bad',
  error: 'bad',
  invalid: 'bad',
  waiting: 'warn',
  running: 'good',
  active: 'calm',
  pilot: 'calm',
  proposed: 'quiet',
  paused: 'quiet',
  retired: 'quiet'
};
