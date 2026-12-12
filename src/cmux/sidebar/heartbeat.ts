import { HEALTH, type Health } from '../../../mods/heartbeat/contract';
import type { HeartbeatPlace, HomeEntry } from './data';
import { homeOf } from './scope';

/**
 * Claude, still running: the only agent a heartbeat's tab can hold.
 */
export const isRunningClaude = (agent: { kind: string; status: string }): boolean =>
  agent.kind === 'claude' && agent.status !== 'ended';

/**
 * Whether the heartbeat's tab is waiting on the operator (a permission prompt, a question), where typed text and its
 * Enter would answer it.
 */
export const heartbeatWaiting = (place: HeartbeatPlace | null): boolean =>
  place !== null &&
  (data.workspaces() ?? []).some((workspace) =>
    workspace.tabs.some(
      (tab) =>
        tab.surfaceId === place.surfaceId &&
        (workspace.agents ?? []).some((agent) => agent.panelId === tab.id && agent.status === 'needs_input')
    )
  );

/**
 * Where the heartbeat is now: its tab, in whichever workspace holds it, while Claude runs there. A closed tab, the
 * shell Claude exited to, or another agent started in that tab has no route.
 */
export const heartbeatRoute = (place: HeartbeatPlace | null): HeartbeatPlace | null => {
  const found =
    place &&
    (data.workspaces() ?? []).find((workspace) =>
      workspace.tabs.some(
        (tab) =>
          tab.surfaceId === place.surfaceId &&
          (workspace.agents ?? []).some((agent) => agent.panelId === tab.id && isRunningClaude(agent))
      )
    );
  return place && found ? { surfaceId: place.surfaceId, workspaceId: found.id } : null;
};

/** Brings a tab forward in its workspace, as cmux's own sessions list does. */
export const goToTab = (place: HeartbeatPlace): void => {
  cmux('workspace.select', { workspace_id: place.workspaceId });
  cmux('surface.focus', { surface_id: place.surfaceId });
};

/**
 * An idle Claude Code session started in `entry`'s home, where a typed command runs at once: the selected workspace's
 * first, then the most recently active. One waiting on the operator or still working is never chosen.
 */
export const idleClaudeTab = (entry: HomeEntry): HeartbeatPlace | null => {
  const homes = Object.keys(DATA.homes);
  const [found] = (data.workspaces() ?? [])
    .flatMap((workspace) =>
      (workspace.agents ?? []).flatMap((agent) => {
        const tab = workspace.tabs.find((item) => item.id === agent.panelId);
        return agent.kind === 'claude' && agent.status === 'idle' && tab?.surfaceId && homeOf(homes, agent.directory) === entry.home
          ? [{ place: { surfaceId: tab.surfaceId, workspaceId: workspace.id }, selected: workspace.selected, at: agent.lastActivityAt }]
          : [];
      })
    )
    .toSorted((first, second) => Number(second.selected) - Number(first.selected) || second.at - first.at);
  return found?.place ?? null;
};

/**
 * Where a button's command is typed: the runner's tab while it's live and not waiting on the operator, else an idle
 * Claude tab in the home; null when neither is open, and the button copies its command for a terminal instead.
 */
export const typingTarget = (entry: HomeEntry): HeartbeatPlace | null => {
  const runner = heartbeatRoute(entry.heartbeat);
  return runner && !heartbeatWaiting(runner) ? runner : idleClaudeTab(entry);
};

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
