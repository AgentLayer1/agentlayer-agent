import { FOLDERS } from '@/config';
import { chosenHost } from '@/hosts/chosen';
import { macApps } from '@/shared/mac-app';
import { CLI_COMMAND } from '@/shared/naming';
import { shellQuoted } from '@/shared/shell-quote';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

/** How the operator of this home works the heartbeat by hand, each fitting after "To do that," or a semicolon. */
export interface HeartbeatWords {
  readonly start: string;
  /** What runs the interval jobs, and the web scout, at once. */
  readonly now: string;
  readonly scout: string;
  /** The Heartbeats page's line on acting on a job. */
  readonly act: string;
}

const hasMacApp = (): boolean => process.platform === 'darwin' && macApps(homedir()).some((path) => existsSync(path));

/**
 * In the host this home's sessions open in: Claude Code's own tab is the runner and takes `/heartbeat`; any other host
 * with an engine runs it from the Mac app, or from a terminal.
 */
export const heartbeatWords = (home: string = FOLDERS.HOME, inMacApp: () => boolean = hasMacApp): HeartbeatWords => {
  const host = chosenHost(home);
  if (!host.engine) {
    return {
      start: 'run /heartbeat in a Claude Code tab',
      now: '/heartbeat now runs it at once',
      scout: '/heartbeat scout runs it at once, from any Claude Code tab',
      act: "In a Claude Code tab here, /heartbeat starts the heartbeat, /heartbeat list shows every job, and /heartbeat run, pause or resume followed by a job's name acts on one."
    };
  }
  const typed = (command: string): string => `( cd ${shellQuoted(home)} && ${CLI_COMMAND} heartbeat ${command} )`;
  const start = inMacApp()
    ? `choose ${host.title} for this agent in Oppi for Mac`
    : `run this in a terminal tab and leave it open: ${typed(`run --engine=${host.name}`)}`;
  return {
    start,
    now: `this runs it at once: ${typed('emit wake')}`,
    scout: `this runs it at once: ${typed('emit scout')}`,
    act: `Ask your agent to run, pause or resume a job. To start the heartbeat, ${start}.`
  };
};
