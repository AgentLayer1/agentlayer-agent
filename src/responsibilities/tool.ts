import { ALERT_ADAPTERS, redrawHome } from '@/workstations/registry';
import { FOLDERS } from '@/config';
import { actOnJob } from '@/responsibilities/command';
import { cachedRoots as defaultRoots } from '@/responsibilities/load';
import { CATEGORY, NAME_PATTERN } from '@/responsibilities/schema';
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
      `Create or change a responsibility in the home's own file (extensions/responsibilities/<name>.md). Set keys of its agreement (title, owns, category (one of ${Object.values(CATEGORY).join(', ')}: what the card's badge says it's about), status, schedule, schedule-text, on (event kinds or \`prefix.*\` patterns, which can stand in for schedule), review, until, engage, notify, tools, done-when, context, model, stale-after, runs-per-day, max-items-per-run, timeout) or its settings (any other flat key, like repos), unset keys, or replace its instructions. The change is merged with the plugin's and team plugins' layers and validated first; an invalid result, or a status move the lifecycle doesn't allow (proposed → pilot → active; paused, retired), is refused whole. Never its commands: that is responsibility_commands, which asks the operator. \`short\` hands off a short job that starts active and ends within 14 days.`,
    inputSchema: {
      name: NAME,
      set: z.record(z.string(), z.union([SCALAR, z.array(SCALAR)])).default({}).describe('Keys to set, as flat values.'),
      unset: z.array(z.string()).default([]).describe('Keys to remove from the home file.'),
      body: z.string().optional().describe('New instructions; leave out to keep the current ones.'),
      short: z.boolean().default(false).describe('A short job handed off mid-session.')
    },
    handler: async ({ name, set, unset, body, short }) => {
      // The schema checks a notify name's shape only; which ones exist is the workstations', known here.
      const known = ALERT_ADAPTERS.map((adapter) => adapter.name);
      const unknown = [set.notify ?? []].flat().map(String).filter((adapter) => !known.includes(adapter));
      if (unknown.length > 0) {
        return { ok: false, errors: unknown.map((adapter) => `notify: "${adapter}" isn't one of ${known.join(', ')}`) };
      }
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
    name: 'responsibility_commands',
    description:
      "Set the shell commands one responsibility's runs may use, by prefix, in the home's file. The list given replaces the home's; an empty one removes them all. Runs only behind the operator's approval, since a command runs with nobody watching.",
    askOnly: true,
    inputSchema: {
      name: NAME,
      commands: z.array(z.string().trim().min(1)).describe("The home's full list of commands after this call.")
    },
    handler: async ({ name, commands }) => {
      const result = writeHome(await defaultRoots(), name, { commands });
      if (result.ok) {
        redrawHome(FOLDERS.HOME);
      }
      return result.ok ? { ok: true, path: result.path, commands } : result;
    }
  })
];
