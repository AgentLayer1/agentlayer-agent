import type { Workstation } from '@/workstations/contract';
import { macAlert, macNotesAdapter, macProposalsAnnouncer } from './notify';

/** The Mac itself: it can't open a session or show the sidebar, but its notifications reach the operator anywhere. */
export const macosWorkstation: Workstation = {
  name: 'macos',
  isHere: () => false,
  alert: macAlert,
  notes: macNotesAdapter,
  announce: macProposalsAnnouncer
};
