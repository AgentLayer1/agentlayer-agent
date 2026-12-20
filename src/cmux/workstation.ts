import type { Workstation } from '@/workstations/contract';
import { cmuxLauncher } from './launcher';
import { cmuxAlert, cmuxNotesAdapter, cmuxProposalsAnnouncer } from './notes';
import { cmuxPlaces } from './places';

export const cmuxWorkstation: Workstation = {
  name: 'cmux',
  launcher: cmuxLauncher,
  alert: cmuxAlert,
  notes: cmuxNotesAdapter,
  announce: cmuxProposalsAnnouncer,
  places: cmuxPlaces
};
