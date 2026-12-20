import type { Workstation } from '@/workstations/contract';
import { cmuxLauncher } from './launcher';
import { refreshSidebarQuietly, sidebarJoined } from './lifecycle';
import { cmuxAlert, cmuxNotesAdapter, cmuxProposalsAnnouncer } from './notes';
import { cmuxPlaces } from './places';

/**
 * cmux as a workstation: sessions open as its tabs, alerts, notes and new proposals arrive as notifications tied to the
 * heartbeat's tab, its own sidebar shows the home, and the web sidebar shown in it links to the runner and console.
 */
export const cmuxWorkstation: Workstation = {
  name: 'cmux',
  launcher: cmuxLauncher,
  alert: cmuxAlert,
  notes: cmuxNotesAdapter,
  announce: cmuxProposalsAnnouncer,
  refresh: (home, work) => refreshSidebarQuietly(home, work),
  joined: sidebarJoined,
  places: cmuxPlaces
};
