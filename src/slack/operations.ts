/**
 * Shared read-only Slack orchestration — workspace and channel resolution, user-name hydration, and message
 * formatting on top of the raw `client.ts` primitives.
 *
 * Both entry points consume these: the CLI's `slack` commands (cli.ts, wraps the results in stdout rendering) and the
 * `slack_*` MCP tools (slack/tool.ts, return the structured results directly). Keeping the orchestration here means
 * the two surfaces can never drift — and the MCP tools run inside the unsandboxed server process, so they read the
 * deny-gated sign-ins that a sandboxed shell running the CLI's `slack` commands cannot.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as slack from './client';
import { formatMessage, renderJson, renderMessagesMarkdown, type Format, type MessageContext } from './format';
import { authCommand } from './oauth';
import {
  eachWorkspace,
  parseSlackUrl,
  resolveChannel,
  resolveChannels,
  signedIn,
  type Ambiguous,
  type Target,
  type Unavailable
} from './resolve';
import { readStore } from './store';
import type { FormattedMessage, SlackChannel, SlackUser } from './types';

const SECONDS_PER_UNIT: Record<string, number> = { h: 3600, d: 86400, w: 604800, m: 2592000 };

/** Parse an `Nh`/`Nd`/`Nw`/`Nm` lookback into an absolute epoch-second `oldest` bound. */
export function parseSince(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /^(\d+)([hdwm])$/.exec(value);
  if (!match) {
    throw new Error(`Invalid since value: ${value}. Use Nh / Nd / Nw / Nm (hours/days/weeks/months).`);
  }
  return Math.floor(Date.now() / 1000) - Number(match[1]) * SECONDS_PER_UNIT[match[2]];
}

/** Resolve a set of user IDs to their info in one workspace, in parallel, dropping any that fail to look up. */
export async function buildUserCache(team: string, userIds: Iterable<string>): Promise<Map<string, SlackUser>> {
  const ids = Array.from(new Set(userIds)).filter(Boolean);
  const pairs = await Promise.all(
    ids.map(async (id) => {
      try {
        return [id, await slack.userInfo(team, id)] as const;
      } catch {
        return null;
      }
    })
  );
  return new Map(pairs.filter((pair): pair is readonly [string, SlackUser] => pair !== null));
}

export interface ChannelHistory {
  workspace: string;
  channel: string;
  channel_id: string;
  count: number;
  messages: FormattedMessage[];
}

export interface BatchHistory {
  requested: number;
  resolved: number;
  missing: string[];
  /** Names more than one workspace has: pass `workspace` or a link to read one. */
  ambiguous: Ambiguous[];
  unavailable: Unavailable[];
  channels: ChannelHistory[];
}

async function hydrate(
  target: Target,
  messages: Awaited<ReturnType<typeof slack.history>>,
  users?: Map<string, SlackUser>
): Promise<ChannelHistory> {
  const known =
    users ??
    (await buildUserCache(target.workspace.team_id, messages.flatMap((message) => (message.user ? [message.user] : []))));
  const ctx: MessageContext = { channelName: target.name, channelId: target.id, users: known };
  const formatted = messages.map((message) => formatMessage(message, ctx));
  return {
    workspace: target.workspace.workspace,
    channel: target.name,
    channel_id: target.id,
    count: formatted.length,
    messages: formatted
  };
}

export async function getHistory(opts: {
  channel: string;
  workspace?: string;
  since?: string;
  limit?: number;
}): Promise<ChannelHistory> {
  const target = await resolveChannel(opts.channel, opts.workspace);
  const messages = await slack.history(target.workspace.team_id, target.id, {
    oldest: parseSince(opts.since),
    limit: opts.limit ?? 100
  });
  return hydrate(target, messages);
}

/** A thread by its message link, or by channel and root timestamp. */
export async function getThread(opts: {
  url?: string;
  channel?: string;
  thread_ts?: string;
  workspace?: string;
}): Promise<ChannelHistory> {
  const link = opts.url ? parseSlackUrl(opts.url) : undefined;
  if (opts.url && !link?.thread_ts) {
    throw new Error(`Not a Slack message link: ${opts.url}. Expected …/archives/<channel>/p<timestamp>.`);
  }
  const channel = opts.url ?? opts.channel;
  const threadTs = link?.thread_ts ?? opts.thread_ts;
  if (!channel || !threadTs) {
    throw new Error('Provide either `url`, or both `channel` and `thread_ts`.');
  }
  const target = await resolveChannel(channel, opts.workspace);
  return hydrate(target, await slack.thread(target.workspace.team_id, target.id, threadTs));
}

export async function getBatchHistory(opts: {
  channels: string[];
  workspace?: string;
  since?: string;
  limit?: number;
}): Promise<BatchHistory> {
  const oldest = parseSince(opts.since);
  const limit = opts.limit ?? 100;
  const { targets, missing, ambiguous, unavailable } = await resolveChannels(opts.channels, opts.workspace);

  // Parallel history fetch (Slack tier-3 limit is 50+/min — safe for batches ≤ 40).
  const histories = await Promise.all(
    targets.map(async (target) => ({
      target,
      messages: await slack.history(target.workspace.team_id, target.id, { oldest, limit })
    }))
  );
  const teams = [...new Set(targets.map((target) => target.workspace.team_id))];
  const users = new Map(
    await Promise.all(
      teams.map(
        async (team) =>
          [
            team,
            await buildUserCache(
              team,
              histories
                .filter((entry) => entry.target.workspace.team_id === team)
                .flatMap((entry) => entry.messages.flatMap((message) => (message.user ? [message.user] : [])))
            )
          ] as const
      )
    )
  );
  const channels = await Promise.all(
    histories.map((entry) => hydrate(entry.target, entry.messages, users.get(entry.target.workspace.team_id)))
  );
  return {
    requested: targets.length + missing.length + ambiguous.length,
    resolved: targets.length,
    missing,
    ambiguous,
    unavailable,
    channels
  };
}

/** Search every workspace (or the one named), newest first, each match tagged with its workspace. */
export async function searchSlack(opts: { query: string; in?: string; since?: string; workspace?: string }) {
  const sinceTs = parseSince(opts.since);
  const query = [
    opts.query,
    ...(opts.in ? [`in:#${opts.in.replace(/^#/, '')}`] : []),
    ...(sinceTs ? [`after:${new Date(sinceTs * 1000).toISOString().slice(0, 10)}`] : [])
  ].join(' ');
  const { results, unavailable } = await eachWorkspace(opts.workspace, (workspace) =>
    slack.searchMessages(workspace.team_id, query, 50)
  );
  return {
    query,
    total: results.reduce((sum, { value }) => sum + value.total, 0),
    matches: results
      .flatMap(({ workspace, value }) => value.matches.map((match) => ({ workspace: workspace.workspace, ...match })))
      .sort((left, right) => Number.parseFloat(right.ts) - Number.parseFloat(left.ts)),
    unavailable
  };
}

export type WorkspaceChannel = SlackChannel & { workspace: string };

/** The channels the operator is a member of, in every workspace (or the one named), sorted by workspace then name. */
export async function getChannels(
  workspace?: string
): Promise<{ channels: WorkspaceChannel[]; unavailable: Unavailable[] }> {
  const { results, unavailable } = await eachWorkspace(workspace, (each) => slack.listChannels(each.team_id));
  return {
    channels: results.flatMap(({ workspace: each, value }) =>
      value
        .slice()
        .sort((left, right) => left.name.localeCompare(right.name))
        .map((channel) => ({ workspace: each.workspace, ...channel }))
    ),
    unavailable
  };
}

export interface WhoamiWorkspace {
  workspace: string;
  team_id: string;
  ok: boolean;
  team?: string;
  url?: string;
  user?: string;
  user_id?: string;
  scope?: string;
  expires_at?: string;
  authed_at?: string;
  error?: string;
}

/**
 * `connected: false` means this agent was never signed in to Slack, so callers can skip Slack quietly. Otherwise each
 * signed-in workspace is listed, `ok: false` with its error when its sign-in no longer works (expired, revoked), so
 * one dead sign-in never hides the others.
 */
export type Whoami = { connected: true; workspaces: WhoamiWorkspace[] } | { connected: false; hint: string };

export async function getWhoami(workspace?: string): Promise<Whoami> {
  const { records, broken } = readStore();
  if (records.length === 0 && broken.length === 0) {
    return { connected: false, hint: `No Slack sign-in yet. Run \`${authCommand()}\` from your own terminal.` };
  }
  const { workspaces, unavailable } = await signedIn(workspace);
  const byTeam = new Map(records.map((record) => [record.team_id, record]));
  return {
    connected: true,
    workspaces: [
      ...workspaces.map((each) => {
        const record = byTeam.get(each.team_id);
        return {
          ok: true,
          workspace: each.workspace,
          team_id: each.team_id,
          team: each.team,
          url: each.url,
          user: each.user,
          user_id: each.user_id,
          scope: record?.scope,
          expires_at: record ? new Date(record.expires_at * 1000).toISOString() : undefined,
          authed_at: record?.authed_at
        };
      }),
      ...unavailable.map((each) => ({
        ok: false,
        workspace: each.workspace,
        team_id: each.workspace,
        error: `${each.error} Sign in again with \`${authCommand(byTeam.has(each.workspace) ? each.workspace : undefined)}\`.`
      }))
    ]
  };
}

export interface WrittenFile {
  workspace: string;
  channel: string;
  count: number;
  path: string;
}

/** Write one channel's history to a file, returning a compact summary instead of the messages. */
export async function writeHistoryFile(history: ChannelHistory, path: string, format: Format): Promise<WrittenFile> {
  const content =
    format === 'markdown' ? renderMessagesMarkdown(history.messages) + '\n' : renderJson(history.messages) + '\n';
  await writeFile(path, content, 'utf8');
  return { workspace: history.workspace, channel: history.channel, count: history.count, path };
}

/**
 * Write each channel of a batch to its own file in `dir`, named by channel id (names repeat across workspaces; ids
 * don't), so a big multi-channel scan returns a small summary instead of megabytes of messages.
 */
export async function writeBatchDir(batch: BatchHistory, dir: string, format: Format): Promise<WrittenFile[]> {
  await mkdir(dir, { recursive: true });
  const ext = format === 'markdown' ? 'md' : 'json';
  return Promise.all(
    batch.channels.map(async (channel) => {
      const file = join(dir, `${channel.channel_id}.${ext}`);
      const content =
        format === 'markdown'
          ? `# ${channel.workspace} · #${channel.channel} (${channel.count})\n\n${renderMessagesMarkdown(channel.messages)}\n`
          : renderJson(channel) + '\n';
      await writeFile(file, content, 'utf8');
      return { workspace: channel.workspace, channel: channel.channel, count: channel.count, path: file };
    })
  );
}
