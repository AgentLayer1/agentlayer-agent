import type { EngineInterface } from 'claude-code';

import { startBridge as startCmuxBridge, stopBridge as stopCmuxBridge } from './adapters/cmux/bridge';
import { CMUX, cmuxLocate, cmuxSidebarShown, cmuxWorkspaces } from './adapters/cmux/workstation';
import type { ModWorkstation } from './contract';
import type { WorkstationPlace } from './place';

// Each function names every adapter's own, since the engine follows `$` only into a function it can name. A new
// workstation is an adapter folder and a line in each.

/** Every workstation the mods work with, mirrored from src/workstations/registry.ts. */
export const WORKSTATIONS: readonly ModWorkstation[] = [CMUX];

export const workstationNamed = (name: string | undefined): ModWorkstation | undefined =>
  WORKSTATIONS.find((station) => station.name === name);

/** Where this session runs, in the workstation it is inside; undefined outside every one. */
export async function workstationHere($: EngineInterface): Promise<{ station: ModWorkstation; place: WorkstationPlace } | undefined> {
  const cmux = await cmuxLocate($);
  return cmux ? { station: CMUX, place: cmux } : undefined;
}

/** The titles of the workspaces open now in every workstation. */
export async function workspacesNow($: EngineInterface): Promise<string[]> {
  return cmuxWorkspaces($);
}

/** Whether a workstation shows the sidebar page, so a home's edits are worth a refresh. */
export async function sidebarShown($: EngineInterface): Promise<boolean> {
  return cmuxSidebarShown($);
}

/** Runs the sidebar page's buttons from this runner tab, in the workstation it is inside; nothing outside every one. */
export async function startBridges($: EngineInterface): Promise<void> {
  const here = await workstationHere($);
  if (here?.station === CMUX) {
    await startCmuxBridge($);
  }
}

export const stopBridges = (): void => {
  stopCmuxBridge();
};
