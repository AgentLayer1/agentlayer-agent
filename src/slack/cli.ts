/**
 * The CLI's `slack` subcommands — read-only Slack access for agentlayer, across every signed-in workspace.
 *
 *   slack auth [--client-id=<id>] [--team=<team id>]   Sign in to one workspace (OAuth with PKCE)
 *   slack whoami                                Print every signed-in workspace
 *   slack list-channels                         List channels operator is a member of
 *   slack history <channel> [--since=24h] [--limit=100] [--out=<file>]
 *   slack batch-history <ch1,ch2,...> [--since=24h] [--limit=100] [--out=<dir>]
 *   slack thread <message link> | <channel> <thread_ts>
 *   slack search <query> [--in=<channel>] [--since=7d]
 *
 * Global flags: --format=json|markdown (default: json), --workspace=<subdomain|team id|name>
 *
 * All operations are read-only. CLI exposes NO subcommands that post, write,
 * or read DMs (token scope also excludes DM and write capabilities).
 *
 * Categorisation is intentionally NOT here — it lives as operator-curated markdown, one map per workspace at
 * `<HOME>/knowledge/concepts/slack-channels*.md`, read by the `slack` skill. The CLI exposes primitives only;
 * multi-channel composition happens in the skill.
 */
import { log as baseLog } from '@/shared/log';
import { parseFormat, renderChannelsMarkdown, renderJson, renderMessagesMarkdown, type Format } from './format';
import {
  getBatchHistory,
  getChannels,
  getHistory,
  getThread,
  getWhoami,
  searchSlack,
  writeBatchDir,
  writeHistoryFile
} from './operations';
import { runAuthFlow } from './oauth';
import { domainOf, type Unavailable } from './resolve';
import { CLI_COMMAND, pluginName } from '@/shared/naming';

const log = baseLog.slack.with('cli');

function parseFlag(args: string[], name: string): string | undefined {
  const found = args.find((a) => a.startsWith(`--${name}=`));
  return found?.slice(name.length + 3);
}

const positional = (args: string[]): string[] => args.filter((arg) => !arg.startsWith('--'));

const unavailableNotes = (unavailable: readonly Unavailable[]): string[] =>
  unavailable.map((entry) => `unavailable: ${entry.workspace}${entry.channel ? ` #${entry.channel}` : ''} (${entry.error})`);

function out(value: unknown, format: Format, mdRenderer?: () => string): void {
  if (format === 'markdown' && mdRenderer) {
    process.stdout.write(mdRenderer() + '\n');
  } else {
    process.stdout.write(renderJson(value) + '\n');
  }
}

export const SLACK_HELP = `\
${CLI_COMMAND} slack — Read-only Slack access for ${pluginName()}

Usage:
  ${CLI_COMMAND} slack <command> [args] [flags]

Commands:
  auth [--client-id=<id>] [--team=<team id>]
                                      Sign in to one workspace (OAuth with PKCE); run once per workspace.
                                      --client-id names that workspace's Slack app (default AGENT_SLACK_CLIENT_ID);
                                      --team signs in again with the app a workspace's sign-in already uses
  whoami                              Show every signed-in workspace
  list-channels                       List channels you're a member of (workspace, name, id, topic)
  history <channel> [--since=24h] [--limit=100] [--out=<file>]
  batch-history <ch1,ch2,...> [--since=24h] [--limit=100] [--out=<dir>]
                                      Multi-channel history in one process (parallel; for skills doing multi-channel scans)
  thread <message link> | <channel> <thread_ts>
  search <query> [--in=<channel>] [--since=7d]

A <channel> is a link (…slack.com/archives/<id>), an id or a #name; a link names its own workspace.

Global flags:
  --workspace=<name>      Narrow to one workspace: its subdomain, team id or name
  --format=json|markdown  Output format (default: json)
  --out=<path>            Write output to disk instead of stdout; prints a compact
                          {workspace, channel, count, path} summary. batch-history writes one
                          <channel id>.<ext> file per channel into the given dir. Use this
                          for large multi-channel scans — a full batch can exceed a
                          tool's stdout buffer and truncate.

Categorisation lives in one map per workspace, <HOME>/knowledge/concepts/slack-channels*.md,
operator-curated markdown read by the /${pluginName()}:slack skill for multi-channel composition.

Setup:
  /${pluginName()}:configure-skills → Slack creates the Slack app and runs the per-operator auth.
`;

async function cmdAuth(args: string[]): Promise<void> {
  const { record, identity } = await runAuthFlow({ clientId: parseFlag(args, 'client-id'), team: parseFlag(args, 'team') });
  log.info(`authenticated as @${identity.user} (${identity.user_id}) in workspace ${identity.team}`);
  out(
    {
      ok: true,
      workspace: domainOf(identity.url),
      team: identity.team,
      team_id: record.team_id,
      user: identity.user,
      user_id: record.user_id,
      authed_at: record.authed_at
    },
    'json'
  );
}

async function cmdWhoami(args: string[], format: Format): Promise<void> {
  const me = await getWhoami(parseFlag(args, 'workspace'));
  if (!me.connected) {
    out(me, format, () => me.hint);
    return;
  }
  out(me, format, () =>
    me.workspaces
      .map((each) =>
        each.ok
          ? `${each.workspace}: @${each.user} (${each.user_id}) in ${each.team}\n  Scopes: ${each.scope}`
          : `${each.workspace}: ${each.error}`
      )
      .join('\n')
  );
}

async function cmdListChannels(args: string[], format: Format): Promise<void> {
  const listed = await getChannels(parseFlag(args, 'workspace'));
  log.info(`list-channels → ${listed.channels.length} channels`);
  out(listed, format, () =>
    [
      ...[...new Set(listed.channels.map((channel) => channel.workspace))].map(
        (workspace) =>
          `## ${workspace}\n\n${renderChannelsMarkdown(listed.channels.filter((channel) => channel.workspace === workspace))}`
      ),
      ...unavailableNotes(listed.unavailable)
    ].join('\n\n')
  );
}

async function cmdHistory(args: string[], format: Format): Promise<void> {
  const [channelArg] = positional(args);
  if (!channelArg)
    throw new Error(`Usage: ${CLI_COMMAND} slack history <channel> [--since=24h] [--limit=100] [--out=<file>]`);
  const limitFlag = parseFlag(args, 'limit');
  const sinceFlag = parseFlag(args, 'since');
  const history = await getHistory({
    channel: channelArg,
    workspace: parseFlag(args, 'workspace'),
    since: sinceFlag,
    limit: limitFlag ? Number(limitFlag) : undefined
  });
  log.info(
    `history ${history.workspace} #${history.channel} → ${history.count} messages${sinceFlag ? ` (since=${sinceFlag})` : ''}`
  );

  // --out=<file> writes the history to disk and prints a compact summary instead
  // of dumping (potentially megabytes of) messages to stdout.
  const outPath = parseFlag(args, 'out');
  if (outPath) {
    const summary = await writeHistoryFile(history, outPath, format);
    out(summary, format, () => `- ${summary.workspace} #${summary.channel} (${summary.count}) → ${summary.path}`);
    return;
  }

  out(history.messages, format, () => renderMessagesMarkdown(history.messages));
}

async function cmdBatchHistory(args: string[], format: Format): Promise<void> {
  const [channelsArg] = positional(args);
  if (!channelsArg) {
    throw new Error(`Usage: ${CLI_COMMAND} slack batch-history <ch1,ch2,...> [--since=24h] [--limit=100] [--out=<dir>]`);
  }
  const limitFlag = parseFlag(args, 'limit');
  const sinceFlag = parseFlag(args, 'since');
  const batch = await getBatchHistory({
    channels: channelsArg.split(','),
    workspace: parseFlag(args, 'workspace'),
    since: sinceFlag,
    limit: limitFlag ? Number(limitFlag) : undefined
  });
  const totalMessages = batch.channels.reduce((sum, channel) => sum + channel.count, 0);
  log.info(
    `batch-history → ${batch.resolved}/${batch.requested} channels, ${totalMessages} messages${sinceFlag ? ` (since=${sinceFlag})` : ''}${batch.missing.length ? `, missing=[${batch.missing.join(',')}]` : ''}`
  );
  const notes = [
    ...(batch.missing.length ? [`missing: ${batch.missing.join(', ')}`] : []),
    ...batch.ambiguous.map((entry) => `ambiguous: ${entry.channel} is in ${entry.workspaces.join(', ')}`),
    ...(batch.unchecked.length ? [`unchecked: ${batch.unchecked.join(', ')}`] : []),
    ...unavailableNotes(batch.unavailable)
  ];

  // --out=<dir> writes one file per channel and prints only a compact summary.
  // A full batch can be >1 MB of markdown — enough to truncate in a tool's stdout
  // buffer — so callers scanning many channels (the slack skill's pulse) should always
  // pass --out and then read the per-channel files.
  const outDir = parseFlag(args, 'out');
  if (outDir) {
    const { channels, ...summary } = batch;
    const written = await writeBatchDir(channels, outDir, format);
    out(
      { ...summary, written },
      format,
      () =>
        [
          ...written.map((entry) => `- ${entry.workspace} #${entry.channel} (${entry.count}) → ${entry.path}`),
          ...notes
        ].join('\n')
    );
    return;
  }

  out(batch, format, () =>
    [
      ...batch.channels
        .filter((channel) => channel.count > 0)
        .map(
          (channel) =>
            `# ${channel.workspace} · #${channel.channel} (${channel.count})\n\n${renderMessagesMarkdown(channel.messages)}`
        ),
      ...notes
    ].join('\n\n---\n\n')
  );
}

async function cmdThread(args: string[], format: Format): Promise<void> {
  const [first, threadTs] = positional(args);
  if (!first) {
    throw new Error(`Usage: ${CLI_COMMAND} slack thread <message link> | <channel> <thread_ts>`);
  }
  const workspace = parseFlag(args, 'workspace');
  const thread = threadTs
    ? await getThread({ channel: first, thread_ts: threadTs, workspace })
    : await getThread({ url: first, workspace });
  log.info(`thread ${thread.workspace} #${thread.channel} → ${thread.count} messages`);
  out(thread.messages, format, () => renderMessagesMarkdown(thread.messages));
}

async function cmdSearch(args: string[], format: Format): Promise<void> {
  const [query] = positional(args);
  if (!query) throw new Error(`Usage: ${CLI_COMMAND} slack search <query> [--in=<channel>] [--since=7d]`);
  const result = await searchSlack({
    query,
    in: parseFlag(args, 'in'),
    since: parseFlag(args, 'since'),
    workspace: parseFlag(args, 'workspace')
  });
  log.info(`search "${result.query}" → ${result.matches.length}/${result.total} matches`);
  out(
    result,
    format,
    () =>
      [
        `Query: \`${result.query}\` — ${result.total} total\n`,
        ...result.matches.map(
          (m) =>
            `**${m.username ?? m.user ?? 'unknown'}** · ${m.workspace} #${m.channel?.name ?? '?'} · ${m.ts}\n> ${m.text}\n`
        ),
        ...unavailableNotes(result.unavailable)
      ].join('\n')
  );
}

export async function runSlackCommand(command: string | undefined, args: string[]): Promise<void> {
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    process.stdout.write(SLACK_HELP);
    return;
  }
  const format = parseFormat(parseFlag(args, 'format'));
  log.debug(`dispatch ${command} ${args.join(' ')}`);

  try {
    switch (command) {
      case 'auth':
        await cmdAuth(args);
        break;
      case 'whoami':
        await cmdWhoami(args, format);
        break;
      case 'list-channels':
        await cmdListChannels(args, format);
        break;
      case 'history':
        await cmdHistory(args, format);
        break;
      case 'batch-history':
        await cmdBatchHistory(args, format);
        break;
      case 'thread':
        await cmdThread(args, format);
        break;
      case 'search':
        await cmdSearch(args, format);
        break;
      default:
        process.stderr.write(`Unknown slack command: ${command}\n\n${SLACK_HELP}`);
        process.exit(2);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error(`${command} failed: ${message}`, err);
    process.stderr.write(`${CLI_COMMAND} slack ${command}: ${message}\n`);
    process.exit(1);
  }
}
