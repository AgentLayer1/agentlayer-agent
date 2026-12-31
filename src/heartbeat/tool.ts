import { defineTool, type ToolDef } from '@/shared/tool-def';
import { finishBrainRefresh, startBrainRefresh } from './brain-refresh';

export const tools: ToolDef[] = [
  defineTool({
    name: 'brain_refresh_start',
    description:
      "Opens the heartbeat's brain refresh, and only that: takes the home's sync lock, saves the home as it stands, and returns " +
      '{ snapshot, summaries }, the daily summaries written since the last flywheel pass. When another sync or refresh ' +
      'holds the lock it changes nothing and returns { status: "SYNC_RUNNING", holder }. A sync the operator asked for uses its own steps.',
    inputSchema: {},
    handler: async () => startBrainRefresh()
  }),
  defineTool({
    name: 'brain_refresh_finish',
    description:
      "Closes the heartbeat's brain refresh, and only that: files closed tasks into their project's archive, rebuilds the finances page " +
      'when the home keeps one, rebuilds the dashboards, commits the home’s local history and frees the sync lock. ' +
      'Returns each step’s result, { failed } on one that broke; the rest still ran.',
    inputSchema: {},
    handler: async () => {
      const { rebuildDashboards } = await import('@/status/html');
      return finishBrainRefresh(rebuildDashboards);
    }
  })
];
