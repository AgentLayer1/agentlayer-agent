import type { Workstation } from '@/workstations/contract';
import { cmuxLauncher } from './launcher';
import { cmuxAlert, cmuxNotesAdapter, cmuxProposalsAnnouncer } from './notes';
import { cmuxPlaces } from './places';

/**
 * cmux as a workstation: sessions open as its tabs, alerts, notes and new proposals arrive as notifications tied to the
 * heartbeat's tab, and the web sidebar shown in it links to the runner.
 */
export const cmuxWorkstation: Workstation = {
  name: 'cmux',
  launcher: cmuxLauncher,
  alert: cmuxAlert,
  notes: cmuxNotesAdapter,
  announce: cmuxProposalsAnnouncer,
  places: cmuxPlaces
};
