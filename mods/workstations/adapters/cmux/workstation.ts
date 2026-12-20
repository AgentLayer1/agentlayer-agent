import type { EngineInterface } from 'claude-code';

import type { ModWorkstation } from '../../contract';
import type { WorkstationPlace } from '../../place';
import { cmux } from './cli';
import { DOCK_CONTROL_ID, workspaceTitles } from './read';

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

// `workstations sidebar install` puts its control in the Dock config, so new windows open the page.
export async function cmuxSidebarShown($: EngineInterface): Promise<boolean> {
  const userHome = await $.env.get('HOME');
  const dock = userHome === undefined ? '' : await $.fs.read(`${userHome}/.config/cmux/dock.json`).catch(() => '');
  return dock.includes(`"${DOCK_CONTROL_ID}"`);
}
