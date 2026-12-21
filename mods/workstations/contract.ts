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
 * Its behaviour is functions its adapter folder exports, prefixed with its name, which `registry.ts` calls by name:
 * `<name>Locate($)` (where this session runs in it, or undefined), `<name>NameRunnerTab($)` and
 * `<name>ClearRunnerTab($)` (the runner's tab marked for session lists to leave out, and back), and, where it shows the sidebar, `<name>SidebarShown($, home)`, `<name>StartBridge($)` and
 * `<name>StopBridge()`. The engine follows `$` only into a function it can name, so they are never reached through
 * this object.
 */
export interface ModWorkstation {
  name: string;
  /** What a new runner tab says about finding it again and running the sidebar's buttons. */
  welcome?: string;
  /** How another tab finds the runner, said when it is refused the runner lock. */
  findRunner?: string;
}
