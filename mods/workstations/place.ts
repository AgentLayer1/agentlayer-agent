/** Where a session sits in a workstation, mirrored from `SessionPlace` in src/sessions/launch.ts. */
export interface WorkstationPlace {
  adapter: string;
  surfaceId: string;
  workspaceId: string;
}
