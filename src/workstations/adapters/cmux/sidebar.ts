import { activeWorkspace } from '../../../../mods/workstations/adapters/cmux/read';
import { pageUrl } from '../../../../mods/workstations/page';
import type { WorkstationSidebar } from '@/workstations/contract';
import { callCmux, cmuxJson, cmuxTooOld, cmuxVersion, MIN_CMUX } from './app';
import { dockHasPage, dockHasSidebar, writeDockControl } from './dock';

// Each agent's page is a Dock tab of its own, opened from the Dock config without an address bar; switching agents is
// choosing its tab. cmux keeps a closed tab closed, and only the Dock's own Reload Dock brings tabs back from the config.
const install = (home: string, agentName: string): { ok: boolean; line: string } => {
  const version = cmuxVersion();
  if (!version || cmuxTooOld(version)) {
    return {
      ok: false,
      line: version
        ? `cmux ${version} is too old for the sidebar: update it to ${MIN_CMUX} or later.`
        : 'cmux isn’t installed in /Applications. Get it from https://cmux.com, then run this again.'
    };
  }
  const written = writeDockControl({ name: agentName, page: pageUrl(home) });
  if (written === 'unreadable') {
    return { ok: false, line: '~/.config/cmux/dock.json isn’t a Dock config cmux reads, so it was left as it was. Fix it, then run this again.' };
  }
  // Shows the Dock when this runs inside cmux; outside it there's nothing to show.
  callCmux(['right-sidebar', 'set', 'dock']);
  const said = written === 'written' ? `${agentName}’s tab is in cmux’s Dock config (backed up first).` : `${agentName}’s tab is in cmux’s Dock config already.`;
  return { ok: true, line: `${said} To open it in a window that’s open now, or bring it back after closing it, choose Reload Dock in the Dock; new windows open it on their own.` };
};

export const cmuxSidebar: WorkstationSidebar = {
  install,
  remember: (home, agentName) => (dockHasSidebar() ? writeDockControl({ name: agentName, page: pageUrl(home) }) : 'unused'),
  shown: (home) => dockHasPage(pageUrl(home)),
  activeWorkspace: () => activeWorkspace(cmuxJson(['--json', 'tree', '--all']))
};
