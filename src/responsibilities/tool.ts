import { redrawHome } from '@/adapters';
import { FOLDERS } from '@/config';
import { actOnJob } from '@/responsibilities/command';
import { cachedRoots as defaultRoots } from '@/responsibilities/load';
import { GRANT, isGrant, NAME_PATTERN } from '@/responsibilities/schema';
import { gatherCards } from '@/responsibilities/status';
import { matchCard } from '@/responsibilities/view';
import { writeHome } from '@/responsibilities/write';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { z } from 'zod';

const NAME = z.string().trim().regex(NAME_PATTERN, 'lowercase letters, digits and hyphens').describe('The responsibility, by its file name.');
const SCALAR = z.union([z.string(), z.number(), z.boolean()]);

export const tools: ToolDef[] = [
  defineTool({
    name: 'responsibility_clear',
    description:
      "Set a failed responsibility back to idle and retire its run's card from the inbox, when its failure needs nothing from the operator (say so to them first, in one line). Its history keeps the run that failed, and it runs again on its schedule. A job that hasn't failed is left as it is.",
    inputSchema: { name: NAME },
    handler: async ({ name }) => {
      const result = await actOnJob('clear', name);
      redrawHome(FOLDERS.HOME);
      return result;
    }
  }),
  defineTool({
    name: 'responsibility_status',
    description:
      "Every responsibility the home runs or could run (its own, a team plugin's, the plugin's built-ins), merged across its layers and joined with its state: what it owns, its schedule and next run, what it may read and do, its last runs, and what needs the operator. Pass a name (or a prefix of exactly one) for one card.",
    inputSchema: { name: z.string().trim().optional().describe('One responsibility, or a prefix of exactly one name; leave out for all.') },
    handler: async ({ name }) => {
      const cards = gatherCards(await defaultRoots());
      return name === undefined ? { responsibilities: cards } : (matchCard(cards, name) ?? { error: `No single responsibility matches "${name}".` });
    }
  }),
  defineTool({
    name: 'responsibility_write',
    description:
      "Create or change a responsibility in the home's own file (extensions/responsibilities/<name>.md). Set keys of its agreement (title, owns, status, schedule, schedule-text, on (event kinds or `prefix.*` patterns, which can stand in for schedule), review, until, engage, notify, tools, done-when, context, model, stale-after, runs-per-day, max-items-per-run, timeout) or its settings (any other flat key, like repos), unset keys, or replace its instructions. The change is merged with the plugin's and team plugins' layers and validated first; an invalid result, or a status move the lifecycle doesn't allow (proposed → pilot → active; paused, retired), is refused whole. Never grants or commands: that is responsibility_grant, which asks the operator. `short` hands off a short job that starts active, ends within 14 days and carries no grants.",
    inputSchema: {
      name: NAME,
      set: z.record(z.string(), z.union([SCALAR, z.array(SCALAR)])).default({}).describe('Keys to set, as flat values.'),
      unset: z.array(z.string()).default([]).describe('Keys to remove from the home file.'),
      body: z.string().optional().describe('New instructions; leave out to keep the current ones.'),
      short: z.boolean().default(false).describe('A short job handed off mid-session.')
    },
    handler: async ({ name, set, unset, body, short }) => {
      const result = writeHome(await defaultRoots(), name, { set, unset, short, ...(body !== undefined ? { body } : {}) });
      if (result.ok) {
        redrawHome(FOLDERS.HOME);
      }
      if (!result.ok) {
        return result;
      }
      const { loaded } = result;
      return {
        ok: true,
        path: result.path,
        created: result.created,
        status: loaded.kind === 'valid' ? loaded.agreement.status : null,
        ...(loaded.warnings.length > 0 ? { warnings: loaded.warnings } : {})
      };
    }
  }),
  defineTool({
    name: 'responsibility_grant',
    description: `Set the outward actions one responsibility may take on its own, in the home's file: ${Object.values(GRANT).join(', ')}, or another plugin's ask-first tool named in full (mcp__plugin_<plugin>__<tool>), and optionally the commands its runs may use, by prefix. Each list given replaces the home's; an empty one removes them all. Runs only behind the operator's approval, since it lets a job act without asking.`,
    askOnly: true,
    inputSchema: {
      name: NAME,
      grants: z
        .array(z.string().refine(isGrant, "one of this plugin's grants, or another plugin's tool as mcp__plugin_<plugin>__<tool>"))
        .describe("The full list of grants after this call: this plugin's, or another plugin's ask-first tool named in full."),
      commands: z.array(z.string().trim().min(1)).optional().describe("The home's full list of commands after this call; leave out to keep them.")
    },
    handler: async ({ name, grants, commands }) => {
      const result = writeHome(await defaultRoots(), name, { grants, ...(commands !== undefined ? { commands } : {}) });
      if (result.ok) {
        redrawHome(FOLDERS.HOME);
      }
      return result.ok ? { ok: true, path: result.path, grants, ...(commands !== undefined ? { commands } : {}) } : result;
    }
  })
];
