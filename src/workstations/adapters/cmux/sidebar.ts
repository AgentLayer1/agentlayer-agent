import { activeWorkspace } from '../../../../mods/workstations/adapters/cmux/read';
import { pageUrl } from '../../../../mods/workstations/page';
import type { WorkstationSidebar } from '@/workstations/contract';
import { cmuxJson, cmuxTooOld, cmuxVersion, MIN_CMUX } from './app';
import { dockHasPage, dockHasSidebar, openInDock, restoreDockConfig, writeDockControl } from './dock';

const OPENED = {
  already: 'is in the Dock.',
  reopening:
    'is coming back in the Dock, with every other agent’s, in a moment: the Dock is rebuilt from its config, so its tabs come back stacked; drag one onto another’s tab bar to make tabs, and if a line is left where they met, run cmux right-sidebar toggle twice.'
} as const;

// Each agent's page is a Dock tab of its own, opened from the Dock config without an address bar; switching agents is
// choosing its tab. Running this again is always safe, and it is how a closed tab comes back.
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
  restoreDockConfig();
  const agent = { name: agentName, page: pageUrl(home) };
  if (writeDockControl(agent) === 'unreadable') {
    return { ok: false, line: '~/.config/cmux/dock.json isn’t a Dock config cmux reads, so it was left as it was. Fix it, then run this again.' };
  }
  const opened = openInDock(agent);
  if (opened === 'outside') {
    return { ok: false, line: `${agentName}’s tab is in cmux’s Dock config. Run this again from a terminal inside cmux to open it.` };
  }
  return { ok: true, line: `${agentName}’s tab ${OPENED[opened]}` };
};

export const cmuxSidebar: WorkstationSidebar = {
  install,
  remember: (home, agentName) => (dockHasSidebar() ? writeDockControl({ name: agentName, page: pageUrl(home) }) : 'unused'),
  shown: (home) => dockHasPage(pageUrl(home)),
  activeWorkspace: () => activeWorkspace(cmuxJson(['--json', 'tree', '--all']))
};
