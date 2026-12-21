import type { EngineInterface } from 'claude-code';

import { cmuxStartBridge, cmuxStopBridge } from './adapters/cmux/bridge';
import { CMUX, cmuxClearRunnerTab, cmuxLocate, cmuxNameRunnerTab, cmuxSidebarShown } from './adapters/cmux/workstation';
import type { ModWorkstation, WorkstationPlace } from './contract';

// Each function names every adapter's own, since the engine follows `$` only into a function it can name. A new
// workstation is an adapter folder and a line in each.

/** Every workstation the mods work with, mirrored from src/workstations/registry.ts. */
const WORKSTATIONS: readonly ModWorkstation[] = [CMUX];

export const workstationNamed = (name: string | undefined): ModWorkstation | undefined =>
  WORKSTATIONS.find((station) => station.name === name);

/** Where this session runs, in the workstation it is inside; undefined outside every one. */
export async function placeHere($: EngineInterface): Promise<WorkstationPlace | undefined> {
  return cmuxLocate($);
}

/** Whether a workstation shows the home's sidebar page, so its edits are worth a refresh. */
export async function sidebarShown($: EngineInterface, home: string): Promise<boolean> {
  return cmuxSidebarShown($, home);
}

/** Runs the sidebar page's buttons from this runner tab, in the workstation it is inside; nothing outside every one. */
export function startBridges($: EngineInterface): void {
  cmuxStartBridge($);
}

export const stopBridges = (): void => {
  cmuxStopBridge();
};

/** Marks the runner's tab as one a session list leaves out, in the workstation it is inside. */
export async function nameRunnerTab($: EngineInterface): Promise<void> {
  await cmuxNameRunnerTab($);
}

/** Gives a tab that stopped being the runner its own title back. */
export async function clearRunnerTab($: EngineInterface): Promise<void> {
  await cmuxClearRunnerTab($);
}
