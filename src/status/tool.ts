import { FILES } from '@/config';
import { stampRefresh, stampSync } from '@/shared/cadence';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { collectAttentionView, saveAttentionQueue, writeAttentionPage } from '@/status/attention';
import { AttentionGroupSchema, attentionData } from '@/status/attention-data';
import { BRIEFS, briefFacts } from '@/status/briefing';
import { buildWork } from '@/work/build';
import { rebuildDashboards } from '@/status/html';
import { z } from 'zod';

export const tools: ToolDef[] = [
  defineTool({
    name: 'dashboard',
    description:
      'Rebuild both derived views in one pass: projects/TASKS.md (from task frontmatter — the top priorities, Blocked, ' +
      'Overdue and a count per project; preserves the goals block) and <HOME>/dashboard.html (the static Agent OS ' +
      'dashboard from a fresh status snapshot), then the sidebar page beside it and its data. Self-contained, no server, ' +
      'zero external requests. Task mutations refresh them automatically; invoke explicitly to force a refresh.',
    inputSchema: {
      sync: z
        .boolean()
        .optional()
        .describe('Only the sync skill sets this: record the run as the last sync before rendering.'),
      refresh: z
        .boolean()
        .optional()
        .describe('Only sync brain sets this: record the run as the last brain refresh, never as a sync.')
    },
    handler: async ({ sync, refresh }) => {
      if (sync) {
        stampSync();
        // A job answers a full sync with `on: [sync.completed]`; a heartbeat that isn't ticking takes none.
        const { raiseEvent } = await import('@/heartbeat/command');
        raiseEvent('sync.completed', 'sync');
      }
      if (refresh) {
        stampRefresh();
      }
      return rebuildDashboards();
    }
  }),
  defineTool({
    name: 'briefing_facts',
    description:
      "What a morning or evening brief can't work out for itself, read-only: the day it is about, that day's Hijri date, " +
      "what the operator has on (`calendar`: that day for a morning, the day after for an evening, null when it isn't known), each entity's tax position when the home keeps finances, the tasks the last brief of this kind named that haven't " +
      'changed since and press on nobody (`heard`), and the cards that left the inbox unanswered in the last day.',
    inputSchema: {
      brief: z.enum(BRIEFS).describe('Which brief is being written.')
    },
    handler: async ({ brief }) => briefFacts(brief, new Date())
  }),
  defineTool({
    name: 'attention_write',
    description:
      "Render attention (today, carried over, this week, this month, the roadmap in flight, and a queue of what's waiting on the " +
      "operator). Without `project` it is the home view across every project: the dashboard's Today → Attention tab, which " +
      'dashboard.html also embeds as an attention-data block. With one it is projects/<project>/attention.html, that project alone, ' +
      'linked from its project card; it re-renders on every dashboard rebuild once it exists. Pass `queue` to replace that ' +
      "scope's cached queue (stamped with the fetch time); omit it to re-render with the last one. Tasks, goals and roadmaps " +
      'are always read live. Returns where to look (`path`) and the attention data: lanes, planned progress, roadmap milestones ' +
      'and queue.',
    inputSchema: {
      project: z
        .string()
        .optional()
        .describe('Project slug for a project page; omit for the home view in the dashboard.'),
      queue: z
        .array(AttentionGroupSchema)
        .optional()
        .describe(
          'Queue groups in display order, each { label, empty, items, unavailable? }: e.g. "My pull requests", ' +
            '"Reviews I owe". `empty` is what the page says when the group has no items; `unavailable` says, once, what ' +
            "couldn't be read."
        )
    },
    handler: async ({ project = '', queue }) => {
      if (queue) {
        saveAttentionQueue(project, queue);
      }
      const work = buildWork();
      const page = project ? writeAttentionPage(project, work) : null;
      await rebuildDashboards();
      const view = page ? page.view : collectAttentionView('', work);
      return { path: page ? page.path : FILES.DASHBOARD, ...attentionData(view) };
    }
  })
];
