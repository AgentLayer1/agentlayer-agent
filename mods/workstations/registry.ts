import type { EngineInterface } from 'claude-code';

import { startBridge as startCmuxBridge, stopBridge as stopCmuxBridge } from './adapters/cmux/bridge';
import { CMUX, cmuxLocate, cmuxSidebarShown, cmuxWorkspaces } from './adapters/cmux/workstation';
import type { ModWorkstation, WorkstationPlace } from './contract';

// Each function names every adapter's own, since the engine follows `$` only into a function it can name. A new
// workstation is an adapter folder and a line in each.

/** Every workstation the mods work with, mirrored from src/workstations/registry.ts. */
const WORKSTATIONS: readonly ModWorkstation[] = [CMUX];

export const workstationNamed = (name: string | undefined): ModWorkstation | undefined =>
  WORKSTATIONS.find((station) => station.name === name);

/** Where this session runs, in the workstation it is inside; undefined outside every one. */
export async function placeHere($: EngineInterface): Promise<WorkstationPlace | undefined> {
  return (await cmuxLocate($)) ?? undefined;
}

/** The titles of the workspaces open now in every workstation. */
export async function workspacesNow($: EngineInterface): Promise<string[]> {
  return cmuxWorkspaces($);
}

/** Whether a workstation shows the home's sidebar page, so its edits are worth a refresh. */
export async function sidebarShown($: EngineInterface, home: string): Promise<boolean> {
  return cmuxSidebarShown($, home);
}

/** Runs the sidebar page's buttons from this runner tab, in the workstation it is inside; nothing outside every one. */
export async function startBridges($: EngineInterface): Promise<void> {
  if (await cmuxLocate($)) {
    await startCmuxBridge($);
  }
}

export const stopBridges = (): void => {
  stopCmuxBridge();
};
