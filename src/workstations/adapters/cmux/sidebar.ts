import { activeWorkspace } from '../../../../mods/workstations/adapters/cmux/read';
import type { WorkstationSidebar } from '@/workstations/contract';
import { cmuxJson, cmuxTooOld, cmuxVersion, MIN_CMUX } from './app';
import { dockSeeded, seedDock, showInDock } from './dock';

const SEEDED = {
  added: 'New cmux windows open it in their Dock too (~/.config/cmux/dock.json, backed up first).',
  present: '',
  unreadable: '~/.config/cmux/dock.json isn’t a Dock config cmux reads, so it was left as it was and new windows won’t open the sidebar.'
} as const;

// The page in this window's Dock and seeded into new windows' Docks. Every agent on the Mac shares the one page in the
// Dock, through its picker.
const install = (page: string, agentName: string): { ok: boolean; line: string } => {
  const version = cmuxVersion();
  if (!version || cmuxTooOld(version)) {
    return {
      ok: false,
      line: version
        ? `cmux ${version} is too old for the sidebar: update it to ${MIN_CMUX} or later.`
        : 'cmux isn’t installed in /Applications. Get it from https://cmux.com, then run this again.'
    };
  }
  const shown = showInDock(page);
  if (shown === 'failed') {
    return { ok: false, line: 'cmux didn’t add the sidebar to the Dock. Run this from a terminal inside cmux.' };
  }
  const said =
    shown === 'shown' ? `${agentName}’s sidebar is in the Dock.` : `A sidebar is in the Dock already; its agent picker reaches ${agentName}.`;
  return { ok: true, line: [said, SEEDED[seedDock(page)]].filter(Boolean).join(' ') };
};

export const cmuxSidebar: WorkstationSidebar = {
  install,
  shown: () => dockSeeded(),
  activeWorkspace: () => activeWorkspace(cmuxJson(['--json', 'tree', '--all']))
};
