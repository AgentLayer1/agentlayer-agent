/**
 * How the plugin reaches the operator's surfaces, one import per adapter. The cores take these and never import an
 * adapter themselves.
 */
import { cmuxWorkstation } from '@/cmux/workstation';
import { macAlert, macNotesAdapter } from '@/desktop/notify';
import type { NoteAdapter } from '@/notes/adapter';
import type { AlertAdapter } from '@/responsibilities/alerts';
import { reportAdapter } from '@/reports/notes';
import type { SessionLauncher } from '@/sessions/launch';
import { agentDisplayName } from '@/shared/agent-name';
import { log } from '@/shared/log';
import { redrawSidebarFeed, type PlacesOf } from '@/sidebar/feed';
import { buildWork } from '@/work/build';
import type { Work } from '@/work/model';
import type { Workstation } from '@/workstations/contract';

/**
 * Every workstation the plugin works with. A new one is an adapter file and a line here.
 */
export const WORKSTATIONS: readonly Workstation[] = [cmuxWorkstation];

/**
 * Every way to open a session beside this one; with none that can reach it, a Start prints what to run by hand.
 */
export const LAUNCHERS: readonly SessionLauncher[] = WORKSTATIONS.flatMap((station) => (station.launcher ? [station.launcher] : []));

/**
 * Every place a note can reach the operator.
 */
export const NOTE_ADAPTERS: readonly NoteAdapter[] = [
  reportAdapter,
  ...WORKSTATIONS.flatMap((station) => (station.notes ? [station.notes] : [])),
  macNotesAdapter
];

/**
 * Every way a responsibility can tell the operator something now, first available first.
 */
export const ALERT_ADAPTERS: readonly AlertAdapter[] = [
  ...WORKSTATIONS.flatMap((station) => (station.alert ? [station.alert] : [])),
  macAlert
];

const placesOf: PlacesOf = (state) =>
  Object.fromEntries(
    WORKSTATIONS.flatMap((station) => {
      const places = station.places?.(state);
      return places ? [[station.name, places]] : [];
    })
  );

/**
 * Redraws every view of the home from `work`: the web sidebar's feed, then each workstation's own view, with how each
 * workstation's went, by its name.
 */
export const refreshHome = (home: string, work: Work): Record<string, string> => {
  redrawSidebarFeed(home, work, placesOf);
  return Object.fromEntries(WORKSTATIONS.flatMap((station) => (station.refresh ? [[station.name, station.refresh(home, work)]] : [])));
};

/**
 * Redraws every surface that shows the home, after a proposal, a note or the heartbeat changed.
 */
export const redrawHome = (home: string): void => {
  // A fresh scan, not the saved model: a summary or task changed since the last dashboard rebuild would be undone.
  refreshHome(home, buildWork());
};

/**
 * The workstations whose own view shows the home.
 */
export const joinedWorkstations = (home: string): string[] =>
  WORKSTATIONS.filter((station) => station.joined?.(home)).map((station) => station.name);

/**
 * Tells the operator new proposals are waiting, wherever a workstation reaches them; one that fails is logged.
 */
export const announceProposals = (titles: readonly string[]): void =>
  WORKSTATIONS.forEach((station) => {
    try {
      station.announce?.(titles, agentDisplayName());
    } catch (error) {
      log.with('proposals').warn(`The new proposals weren't announced: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
