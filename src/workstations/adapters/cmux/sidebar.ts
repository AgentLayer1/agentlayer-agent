import { activeWorkspace } from '../../../../mods/workstations/adapters/cmux/read';
import { pageUrl } from '../../../../mods/workstations/page';
import type { WorkstationSidebar } from '@/workstations/contract';
import { cmuxJson, cmuxTooOld, cmuxVersion, MIN_CMUX } from './app';
import { dockHasPage, dockHasSidebar, showInDock, writeDockControl } from './dock';

const WRITTEN = {
  written: 'New cmux windows open it as a Dock tab of its own (~/.config/cmux/dock.json, backed up first).',
  present: '',
  unreadable: '~/.config/cmux/dock.json isn’t a Dock config cmux reads, so it was left as it was and new windows won’t open the sidebar.'
} as const;

// Each agent's page is a Dock tab of its own, here and in every new window; switching agents is choosing its tab.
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
  const agent = { name: agentName, page: pageUrl(home) };
  const shown = showInDock(agent);
  if (shown === 'failed') {
    return { ok: false, line: 'cmux didn’t add the sidebar to the Dock. Run this from a terminal inside cmux.' };
  }
  const said = shown === 'shown' ? `${agentName}’s sidebar is in the Dock.` : `${agentName}’s sidebar is in the Dock already.`;
  return { ok: true, line: [said, WRITTEN[writeDockControl(agent)]].filter(Boolean).join(' ') };
};

export const cmuxSidebar: WorkstationSidebar = {
  install,
  remember: (home, agentName) => (dockHasSidebar() ? writeDockControl({ name: agentName, page: pageUrl(home) }) : 'unused'),
  shown: (home) => dockHasPage(pageUrl(home)),
  activeWorkspace: () => activeWorkspace(cmuxJson(['--json', 'tree', '--all']))
};
