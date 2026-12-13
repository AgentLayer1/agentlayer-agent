import { HEALTH, type Health } from '../../../mods/heartbeat/contract';
import type { HeartbeatPlace, HomeEntry } from './data';

/**
 * Claude, still running: the only agent a heartbeat's tab can hold.
 */
const isRunningClaude = (agent: { kind: string; status: string }): boolean =>
  agent.kind === 'claude' && agent.status !== 'ended';

// The runner's own session, still running: a Claude started later in its tab, once it exited, is someone else.
const isRunner = (place: HeartbeatPlace | null, agent: Agent): boolean =>
  isRunningClaude(agent) && (place?.session === undefined || agent.id === place.session);

// Where a tab is now: the workspace whose tab has its surface, while the agents in that tab pass `fits`.
const placeOf = (place: HeartbeatPlace | null | undefined, fits: (agents: readonly Agent[]) => boolean): HeartbeatPlace | null => {
  const found =
    place &&
    (data.workspaces() ?? []).find((workspace) =>
      workspace.tabs.some(
        (tab) => tab.surfaceId === place.surfaceId && fits((workspace.agents ?? []).filter((agent) => agent.panelId === tab.id))
      )
    );
  return place && found ? { surfaceId: place.surfaceId, workspaceId: found.id } : null;
};

/**
 * Where the heartbeat is now: its tab, in whichever workspace holds it, while Claude runs there. A closed tab, the
 * shell Claude exited to, or another agent started in that tab has no route.
 */
export const heartbeatRoute = (place: HeartbeatPlace | null): HeartbeatPlace | null =>
  placeOf(place, (agents) => agents.some((agent) => isRunner(place, agent)));

/** Whether the runner's tab waits on the operator now: a permission prompt or a question. */
export const runnerWaiting = (place: HeartbeatPlace | null): boolean =>
  placeOf(place, (agents) => agents.some((agent) => isRunner(place, agent) && agent.status === 'needs_input')) !== null;

/** Brings a tab forward in its workspace, as cmux's own sessions list does. */
export const goToTab = (place: HeartbeatPlace): void => {
  cmux('workspace.select', { workspace_id: place.workspaceId });
  cmux('surface.focus', { surface_id: place.surfaceId });
};

/**
 * The tab the buttons type into: this home's console, in whichever workspace now holds it, while cmux shows it with no
 * agent running there. Null when it was never opened, was closed, or its tab now runs something else.
 */
export const consoleTab = (entry: HomeEntry): HeartbeatPlace | null => placeOf(entry.console, (agents) => agents.length === 0);

/** The tab the operator is looking at: the selected workspace's focused one, if cmux says. */
export const focusedSurface = (): string | undefined =>
  (data.workspaces() ?? []).find((workspace) => workspace.selected)?.tabs.find((tab) => tab.focused)?.surfaceId;

/** What the sidebar says of a heartbeat: the view's health, or `gone` for a runner tab cmux no longer shows. */
export type ShownHealth = Health | 'gone';

/**
 * The heartbeat's health as the sidebar shows it: the entry's, as of its last write, save that a live one whose runner
 * tab cmux no longer shows with Claude running is gone. Nothing else overrides it: an open tab says nothing of whether
 * the heartbeat ticks or was turned off.
 */
export const shownHealth = (entry: HomeEntry): ShownHealth => {
  const { health } = entry.heartbeatState;
  return health === HEALTH.live && entry.heartbeat && !heartbeatRoute(entry.heartbeat) ? 'gone' : health;
};
