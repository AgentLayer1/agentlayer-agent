import type { HomeState } from '@/workstations/sidebar/entry';
import type { Places } from '@/workstations/contract';
import type { RunnerLock } from '../../../../mods/heartbeat/contract';
import type { WorkstationPlace } from '../../../../mods/workstations/contract';
import { CMUX_NAME } from './app';

/** The runner's tab in cmux, where its notifications land; null when no runner holds the lock from a cmux tab. */
export const runnerTab = (runner: RunnerLock | null): WorkstationPlace | null => {
  const place = runner?.place;
  return place?.adapter === CMUX_NAME ? place : null;
};

// cmux names its tabs and workspaces by UUID; anything else read back from a file never becomes a link.
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/** The home's runner tab, for the web sidebar shown in cmux; null when no runner holds the lock from a cmux tab. */
export const cmuxPlaces = (state: HomeState): Places | null => {
  const tab = runnerTab(state.heartbeat);
  return tab && UUID.test(tab.workspaceId) && UUID.test(tab.surfaceId)
    ? { label: 'Open in cmux', links: [{ label: 'Runner', href: `cmux://workspace/${tab.workspaceId}/surface/${tab.surfaceId}` }] }
    : null;
};
