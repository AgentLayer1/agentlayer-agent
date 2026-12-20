import type { EngineInterface } from 'claude-code';

import type { ModWorkstation, WorkstationPlace } from '../../contract';
import { parseJson } from '../../../heartbeat/contract';
import { pageUrl, samePage } from '../../page';
import { cmux } from './cli';
import { sidebarControls, workspaceTitles } from './read';

export const CMUX: ModWorkstation = {
  name: 'cmux',
  welcome: "The sidebar's Runner link, under its jobs, brings you back here, and this tab runs the sidebar's buttons.",
  findRunner: "In cmux, the sidebar's Runner link, under its jobs, goes to its tab."
};

export async function cmuxLocate($: EngineInterface): Promise<WorkstationPlace | null> {
  const [surfaceId, workspaceId] = await Promise.all([$.env.get('CMUX_SURFACE_ID'), $.env.get('CMUX_WORKSPACE_ID')]);
  return surfaceId && workspaceId ? { adapter: CMUX.name, surfaceId, workspaceId } : null;
}

export async function cmuxWorkspaces($: EngineInterface): Promise<string[]> {
  const listed = await cmux($, ['workspace', 'list']);
  return listed === null ? [] : workspaceTitles(listed);
}

// `workstations sidebar install` puts the home's own control in the Dock config, so new windows open its page.
export async function cmuxSidebarShown($: EngineInterface, home: string): Promise<boolean> {
  const userHome = await $.env.get('HOME');
  const dock = userHome === undefined ? '' : await $.fs.read(`${userHome}/.config/cmux/dock.json`).catch(() => '');
  return sidebarControls(parseJson(dock)).some((control) => samePage(control.url, pageUrl(home)));
}
