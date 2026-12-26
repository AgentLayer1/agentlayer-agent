import { pathToFileURL } from 'node:url';
import { activeWindow, createdWorkspace, homeWorkspace } from '../../../../mods/workstations/adapters/cmux/read';
import { pageUrl } from '../../../../mods/workstations/page';
import type { WorkstationSidebar } from '@/workstations/contract';
import { callCmux, cmuxJson, cmuxTooOld, cmuxVersion, MIN_CMUX, type CmuxCall } from './app';
import { dockHasPage, openInDock, writeDockControl } from './dock';

const OPENED = {
  already: 'is in the Dock.',
  reopening:
    'is coming back in the Dock, with every other agent’s, in a moment: the Dock is rebuilt from its config, so its tabs come back stacked (drag one onto another’s tab bar to make tabs), and a Dock tab the config doesn’t list closes.'
} as const;

// Each agent's page is a Dock tab of its own, opened from the Dock config without an address bar; switching agents is
// choosing its tab. Run again, it changes nothing while the tab is open, and brings a closed one back by rebuilding the
// window's Dock from its config.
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
  if (writeDockControl(agent, home) === 'unreadable') {
    return { ok: false, line: '~/.config/cmux/dock.json isn’t a Dock config cmux reads, so it was left as it was. Fix it, then run this again.' };
  }
  const opened = openInDock(agent, home);
  if (opened === 'outside') {
    return { ok: false, line: `${agentName}’s tab is in cmux’s Dock config. Run this again from a terminal inside cmux to open it.` };
  }
  return { ok: true, line: `${agentName}’s tab ${OPENED[opened]}` };
};

/**
 * A file of the home as a tab of the workspace, never of the Dock the page sits in: markdown in cmux's formatted view.
 * `cmux open` puts a page in a split of its own, so a page gets a browser tab instead.
 */
export const openArgs = (path: string, workspace: string | null): string[] => {
  const where = [...(workspace ? ['--workspace', workspace] : []), '--focus', 'true'];
  return /\.html?$/i.test(path) ? ['new-surface', '--type', 'browser', '--url', pathToFileURL(path).href, ...where] : ['open', path, ...where];
};

export const workspaceForWith =
  (call: (args: string[]) => CmuxCall) =>
  (home: string, agentName: string): string | null => {
    const window = activeWindow(cmuxJson(['--json', 'tree', '--all'], call));
    const inWindow = window ? ['--window', window] : [];
    const listed = cmuxJson(['--json', 'workspace', 'list', ...inWindow], call);
    if (listed === null) {
      return null;
    }
    return homeWorkspace(listed, home) ?? createdWorkspace(cmuxJson(['--json', 'workspace', 'create', '--cwd', home, '--name', agentName, ...inWindow], call));
  };

export const cmuxSidebar: WorkstationSidebar = {
  install,
  remember: (home, agentName) => writeDockControl({ name: agentName, page: pageUrl(home) }, home),
  shown: (home) => dockHasPage(pageUrl(home)),
  workspaceFor: workspaceForWith(callCmux)
};

export const cmuxOpenFile = (_home: string, path: string, workspace: string | null): void => {
  if (workspace) {
    callCmux(['select-workspace', '--workspace', workspace]);
  }
  const { ok, output } = callCmux(openArgs(path, workspace));
  if (!ok) {
    throw new Error(output || 'cmux didn’t open it.');
  }
};
