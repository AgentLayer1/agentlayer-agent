import { existsSync } from 'node:fs';
import type { Workstation } from '@/workstations/contract';
import { CMUX_APP, CMUX_NAME } from './app';
import { runCmuxCommand } from './command';
import { cmuxFootprint } from './footprint';
import { cmuxLauncher } from './launcher';
import { cmuxAlert, cmuxNotesAdapter, cmuxProposalsAnnouncer } from './notes';
import { cmuxPlaces } from './places';
import { cmuxOpenFile, cmuxSidebar } from './sidebar';

export const cmuxWorkstation: Workstation = {
  name: CMUX_NAME,
  installed: () => process.platform === 'darwin' && existsSync(CMUX_APP),
  locate: cmuxLauncher.locate,
  start: cmuxLauncher.start,
  openFile: cmuxOpenFile,
  alert: cmuxAlert,
  notes: cmuxNotesAdapter,
  announce: cmuxProposalsAnnouncer,
  places: cmuxPlaces,
  sidebar: cmuxSidebar,
  footprint: cmuxFootprint,
  localDirs: ['.cmux'],
  command: runCmuxCommand
};
