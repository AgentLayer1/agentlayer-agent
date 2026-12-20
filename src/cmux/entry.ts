import { CLI_PATH } from '@/shared/naming';
import { shellQuoted } from '@/shared/shell-quote';
import { sidebarEntry, type HomeState } from '@/sidebar/entry';
import type { Work } from '@/work/model';
import type { RunnerLock } from '../../mods/heartbeat/contract';
import { consolePlace } from './console-claim';
import { runnerTab } from './places';
import type { HeartbeatPlace, HomeEntry } from './sidebar/data';

// The runner's cmux tab, the home card's place; null when no runner holds the lock from a cmux tab.
const heartbeatPlace = (heartbeat: RunnerLock | null): HeartbeatPlace | null => {
  const place = runnerTab(heartbeat);
  return place && heartbeat
    ? { surfaceId: place.surfaceId, workspaceId: place.workspaceId, session: heartbeat.session }
    : null;
};

/**
 * What the cmux sidebar shows of the home at `home`: what every sidebar shows, with the cmux tabs it can go to (the
 * runner's and the console's) and the command a new console pane runs.
 */
export const homeEntry = (home: string, work: Work, state: Partial<HomeState> = {}, now: Date = new Date()): HomeEntry => ({
  ...sidebarEntry(home, work, state, now),
  heartbeat: heartbeatPlace(state.heartbeat ?? null),
  console: consolePlace(),
  // cmux runs a pane's command as `exec -l <command>` in a shell that read no profile, so the command is one program
  // (`env`, never a builtin) and names bun by its path: the operator's PATH isn't there.
  consoleCommand: `env AGENT_HOME=${shellQuoted(home)} ${shellQuoted(process.execPath)} ${shellQuoted(CLI_PATH)} cmux console`
});
