import type { SessionPlace } from '@/sessions/launch';
import type { HomeState } from '@/sidebar/entry';
import type { PlaceLink, Places } from '@/workstations/contract';
import type { RunnerLock } from '../../mods/heartbeat/contract';
import { consolePlace, type ConsolePlace } from './console-claim';

/** The runner's tab in cmux, the home card's place; null when no runner holds the lock from a cmux tab. */
export const runnerTab = (runner: RunnerLock | null): SessionPlace | null => {
  const cmux = runner?.place?.cmux;
  return cmux ? { adapter: 'cmux', surfaceId: cmux.surfaceId, workspaceId: cmux.workspaceId } : null;
};

// cmux names its tabs and workspaces by UUID; anything else read back from a file never becomes a link.
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

const tabLink = (label: string, place: ConsolePlace | null): PlaceLink[] =>
  place && UUID.test(place.workspaceId) && UUID.test(place.surfaceId)
    ? [{ label, href: `cmux://workspace/${place.workspaceId}/surface/${place.surfaceId}` }]
    : [];

/** The home's runner and console tabs, for the web sidebar shown in cmux; null when neither is open. */
export const cmuxPlaces = (state: HomeState): Places | null => {
  const links = [...tabLink('Runner', runnerTab(state.heartbeat)), ...tabLink('Console', consolePlace())];
  return links.length ? { label: 'Open in cmux', links } : null;
};
