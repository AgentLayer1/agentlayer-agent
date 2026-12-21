import type { EngineInterface } from 'claude-code';

import type { ModWorkstation, WorkstationPlace } from '../../contract';
import { parseJson } from '../../../heartbeat/contract';
import { pageUrl } from '../../page';
import { cmux } from './cli';
import { dockConfigPath, dockOpens } from './read';

export const CMUX: ModWorkstation = {
  name: 'cmux',
  welcome: "The sidebar's Runner link, under its jobs, brings you back here, and this tab runs the sidebar's buttons.",
  findRunner: "In cmux, the sidebar's Runner link, under its jobs, goes to its tab."
};

export async function cmuxLocate($: EngineInterface): Promise<WorkstationPlace | undefined> {
  const [surfaceId, workspaceId] = await Promise.all([$.env.get('CMUX_SURFACE_ID'), $.env.get('CMUX_WORKSPACE_ID')]);
  return surfaceId && workspaceId ? { adapter: CMUX.name, surfaceId, workspaceId } : undefined;
}

// A tab title's trailing `#background` is the cmux Manager's sign of a tab that runs on its own: it leaves the session
// out of its list. Cleared when the tab stops being the runner, so it gets its own title back.
export async function cmuxNameRunnerTab($: EngineInterface): Promise<void> {
  const place = await cmuxLocate($);
  if (place) {
    await cmux($, ['tab-action', '--action', 'rename', '--surface', place.surfaceId, '--workspace', place.workspaceId, '--title', 'Heartbeat #background']);
  }
}

export async function cmuxClearRunnerTab($: EngineInterface): Promise<void> {
  const place = await cmuxLocate($);
  if (place) {
    await cmux($, ['tab-action', '--action', 'clear-name', '--surface', place.surfaceId, '--workspace', place.workspaceId]);
  }
}

// `workstations sidebar install` puts the home's own control in the Dock config, so new windows open its page.
export async function cmuxSidebarShown($: EngineInterface, home: string): Promise<boolean> {
  const userHome = await $.env.get('HOME');
  const dock = userHome === undefined ? '' : await $.fs.read(dockConfigPath(userHome)).catch(() => '');
  return dockOpens(parseJson(dock), pageUrl(home));
}
