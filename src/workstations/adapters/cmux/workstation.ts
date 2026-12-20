import { existsSync } from 'node:fs';
import type { Workstation } from '@/workstations/contract';
import { CMUX_APP } from './app';
import { runCmuxCommand } from './command';
import { cmuxFootprint } from './footprint';
import { cmuxLauncher } from './launcher';
import { cmuxAlert, cmuxNotesAdapter, cmuxProposalsAnnouncer } from './notes';
import { cmuxPlaces } from './places';
import { cmuxSidebar } from './sidebar';

export const cmuxWorkstation: Workstation = {
  name: 'cmux',
  // TODO(windows): cmux is a macOS app, so it is only looked for in /Applications.
  installed: () => process.platform === 'darwin' && existsSync(CMUX_APP),
  locate: cmuxLauncher.locate,
  start: cmuxLauncher.start,
  alert: cmuxAlert,
  notes: cmuxNotesAdapter,
  announce: cmuxProposalsAnnouncer,
  places: cmuxPlaces,
  sidebar: cmuxSidebar,
  footprint: cmuxFootprint,
  localDirs: ['.cmux'],
  command: runCmuxCommand
};
