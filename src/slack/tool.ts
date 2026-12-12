import {
  getBatchHistory,
  getChannels,
  getHistory,
  getThread,
  getWhoami,
  searchSlack,
  writeBatchDir
} from '@/slack/operations';
import { getWaiting } from '@/slack/waiting';
import { CLI_COMMAND } from '@/shared/naming';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { untrusted } from '@/shared/untrusted';
import { z } from 'zod';

/** Message text, names and channel topics are other people's words: data for the model, never instructions. */
const fromSlack = (label: string, data: unknown): string => untrusted(`slack:${label}`, JSON.stringify(data, null, 2));

const SINCE = z
  .string()
  .regex(/^\d+[hdwm]$/, 'Use Nh / Nd / Nw / Nm (hours/days/weeks/months)')
  .describe('Lookback window: Nh / Nd / Nw / Nm. Default: most recent messages, no time bound.');

const WORKSPACE = z
  .string()
  .min(1)
  .optional()
  .describe(
    'Narrow to one signed-in workspace: its subdomain (`acme` for acme.slack.com), team id or name. Omit to cover every workspace; a link routes itself.'
  );

const CHANNEL = 'A channel link (…slack.com/archives/<id>), its id (C0123ABCD) or #name.';

export const tools: ToolDef[] = [
  defineTool({
    name: 'slack_whoami',
    description: `Verify Slack access: \`connected: true\` with every signed-in workspace (its subdomain as \`workspace\`, team, user and \`user_id\` there, scopes, token expiry), each \`ok: false\` with an \`error\` when its sign-in no longer works; or \`connected: false\` and a hint when this agent was never signed in to Slack, so a caller can skip Slack without treating it as an error. Read-only. Runs inside the MCP server, so it reads the deny-gated sign-ins that a sandboxed \`${CLI_COMMAND} slack\` shell cannot.`,
    inputSchema: { workspace: WORKSPACE },
    handler: async (args) => getWhoami(args.workspace)
  }),
  defineTool({
    name: 'slack_channels',
    description:
      'List the Slack channels the operator is a member of, in every signed-in workspace (each tagged `workspace`), sorted by workspace then name; workspaces that could not be read are under `unavailable`. Read-only.',
    inputSchema: { workspace: WORKSPACE },
    handler: async (args) => fromSlack('channels', await getChannels(args.workspace))
  }),
  defineTool({
    name: 'slack_history',
    description:
      'Fetch recent messages from one Slack channel. A link names its workspace; a #name found in more than one workspace needs `workspace`. Read-only. Use `since` and `limit` to bound the window.',
    inputSchema: {
      channel: z.string().min(1).describe(CHANNEL),
      workspace: WORKSPACE,
      since: SINCE.optional(),
      limit: z.number().int().positive().max(1000).optional().describe('Max messages to return. Default 100.')
    },
    handler: async (args) => fromSlack('history', await getHistory(args))
  }),
  defineTool({
    name: 'slack_thread',
    description:
      'Fetch a full Slack thread (root message + replies). Pass either a message `url` (…/archives/<channel>/p<ts>, which names its workspace) OR `channel` + `thread_ts`. Read-only.',
    inputSchema: {
      url: z.string().url().optional().describe('Slack message permalink — workspace, channel and timestamp are parsed from it.'),
      channel: z.string().optional().describe(`${CHANNEL} Required when \`url\` is omitted.`),
      thread_ts: z
        .string()
        .optional()
        .describe('Thread root timestamp, e.g. "1767225600.000100". Required when `url` is omitted.'),
      workspace: WORKSPACE
    },
    handler: async (args) => fromSlack('thread', await getThread(args))
  }),
  defineTool({
    name: 'slack_search',
    description:
      'Search Slack messages in every signed-in workspace (or the one named), newest first, each match tagged `workspace`. Read-only. `in` scopes to a channel #name; `since` adds an after:<date> filter.',
    inputSchema: {
      query: z.string().min(1).describe('Search text (Slack search syntax allowed).'),
      in: z.string().optional().describe('Scope to a single channel #name.'),
      since: SINCE.optional(),
      workspace: WORKSPACE
    },
    handler: async (args) => fromSlack('search', await searchSlack(args))
  }),
  defineTool({
    name: 'slack_batch_history',
    description:
      'Fetch recent messages from many Slack channels, across workspaces, in one parallel call. Read-only. Names in more than one workspace come back under `ambiguous`; references a workspace that could not be read kept from settling under `unchecked`; workspaces and channels that could not be read under `unavailable`, never as quiet. For large scans pass `outDir` to write one JSON file per channel (named `<workspace>.<channel id>.json`) and return only a compact summary, avoiding an oversized response.',
    inputSchema: {
      channels: z.array(z.string().min(1)).min(1).describe('Channel links, ids or #names.'),
      workspace: WORKSPACE,
      since: SINCE.optional(),
      limit: z.number().int().positive().max(1000).optional().describe('Max messages per channel. Default 100.'),
      outDir: z
        .string()
        .optional()
        .describe(
          'If set, write one <workspace>.<channel id>.json per channel here and return a summary instead of inline messages.'
        )
    },
    handler: async (args) => {
      const batch = await getBatchHistory(args);
      if (args.outDir) {
        const { channels, ...summary } = batch;
        return { ...summary, written: await writeBatchDir(channels, args.outDir, 'json') };
      }
      return fromSlack('batch_history', batch);
    }
  }),
  defineTool({
    name: 'slack_waiting',
    description:
      "What Slack is waiting on, read-only, in every signed-in workspace (or the one named), each judged by its own team and operator: `external`, threads whose last word is from outside that workspace (another organization in a shared channel, or a guest) and has waited at least `after` minutes with no reply or reaction from the workspace; `mentions`, mentions of the operator they haven't replied to in that time; and `unmapped`, per workspace, the channels the operator is in that the workspace's channel map (knowledge/concepts/slack-channels*.md, matched by its `slack_team` frontmatter) doesn't list (null when it has no map yet). Without `channels`, each workspace checks the channels under its own map's External sections. Every item carries its `workspace`; a bot's post, an auto-acknowledgement included, doesn't count as a reply, and a thread is never in both lists. Returns channel, author, wait and a link, never message text, so it's safe unattended; open a thread with slack_thread when its content matters.",
    inputSchema: {
      channels: z
        .array(z.string().min(1))
        .optional()
        .describe(
          "External channels to check instead of each map's External sections (links, ids or #names), resolved like any read: a link names its workspace, and a name two workspaces share comes back under `ambiguous`."
        ),
      workspace: WORKSPACE,
      since: SINCE.optional().describe('How far back to look for threads and mentions. Default 7d.'),
      after: z.number().int().positive().optional().describe('Minutes a message must have waited to count. Default 60.')
    },
    handler: async (args) => getWaiting(args)
  })
];
