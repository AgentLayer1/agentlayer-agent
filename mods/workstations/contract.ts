/** Where a session sits in a workstation; src/sessions/launch.ts names it `SessionPlace`. */
export interface WorkstationPlace {
  adapter: string;
  surfaceId: string;
  workspaceId: string;
}

/**
 * What the mods know of a workstation, mirrored from src/workstations/contract.ts, which a mod can't import. Which one a
 * session is in is read from its environment, never assumed.
 *
 * Its behaviour is functions its adapter folder exports, which `registry.ts` calls by name: `locate($)` (where this
 * session runs in it, or null), `workspaces($)` (the titles of the workspaces open now), and, where it shows the sidebar,
 * `sidebarShown($, home)`, `startBridge($)` and `stopBridge()`. The engine follows `$` only into a function it can name, so
 * they are never reached through this object.
 */
export interface ModWorkstation {
  name: string;
  /** What a new runner tab says about finding it again and running the sidebar's buttons. */
  welcome?: string;
  /** How another tab finds the runner, said when it is refused the runner lock. */
  findRunner?: string;
}
