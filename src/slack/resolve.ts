/**
 * Which workspaces a read reaches, and which workspace a channel lives in. There is no default workspace: a link names
 * its own by its host, a channel id is probed in each until one has it, a name is looked up in each, and a name that
 * more than one workspace has is reported, never guessed.
 */
import type { AuthTestResponse } from './api';
import * as slack from './client';
import { readStore } from './store';
import type { SlackRecord } from './types';

/** A signed-in workspace, labelled from `auth.test`, with its sign-in's facts (never its tokens). */
export interface Workspace {
  /** Its Slack subdomain (`acme` for acme.slack.com): how every result names the workspace. */
  workspace: string;
  team_id: string;
  team: string;
  url: string;
  user: string;
  user_id: string;
  scope: string;
  expires_at: string;
  authed_at: string;
}

/** A workspace a read couldn't reach, and why: by subdomain when known, else its team id or the file. */
export interface Unavailable {
  workspace: string;
  team_id?: string;
  error: string;
}

export interface Target {
  workspace: Workspace;
  id: string;
  name: string;
}

export interface Ambiguous {
  channel: string;
  workspaces: string[];
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const domainOf = (url: string): string => new URL(url).hostname.split('.')[0] ?? url;

/** Runs `work` on each item in parallel; an item that fails becomes `unavailable` instead of failing the rest. */
const settle = async <T, R>(
  items: readonly T[],
  work: (item: T) => Promise<R>,
  failedAs: (item: T) => Omit<Unavailable, 'error'>
): Promise<{ results: Array<{ item: T; value: R }>; unavailable: Unavailable[] }> => {
  const settled = await Promise.all(
    items.map(async (item) => {
      try {
        return { ok: true as const, item, value: await work(item) };
      } catch (error) {
        return { ok: false as const, failed: { ...failedAs(item), error: messageOf(error) } };
      }
    })
  );
  return {
    results: settled.flatMap((entry) => (entry.ok ? [{ item: entry.item, value: entry.value }] : [])),
    unavailable: settled.flatMap((entry) => (entry.ok ? [] : [entry.failed]))
  };
};

// Labels never change for a sign-in's lifetime in practice, so one auth.test per workspace per process; a failed one
// isn't kept, so the next read retries.
const identities = new Map<string, Promise<AuthTestResponse>>();

const identify = (team: string): Promise<AuthTestResponse> => {
  const known = identities.get(team);
  if (known) {
    return known;
  }
  const pending = slack.authTest(team).catch((error: unknown) => {
    identities.delete(team);
    throw error;
  });
  identities.set(team, pending);
  return pending;
};

const toWorkspace = (record: SlackRecord, identity: AuthTestResponse): Workspace => ({
  workspace: domainOf(identity.url),
  team_id: record.team_id,
  team: identity.team,
  url: identity.url,
  user: identity.user,
  user_id: record.user_id,
  scope: record.scope,
  expires_at: new Date(record.expires_at * 1000).toISOString(),
  authed_at: record.authed_at
});

const matches = (filter: string, ...labels: Array<string | undefined>): boolean =>
  labels.some((label) => label?.toLowerCase() === filter.toLowerCase());

/**
 * Every signed-in workspace that answers, in team-id order, narrowed to `filter` (a subdomain, team id or name) when
 * one is given, and the sign-ins that didn't answer. A filter that matches nothing throws, naming what is signed in.
 */
export const signedIn = async (filter?: string): Promise<{ workspaces: Workspace[]; unavailable: Unavailable[] }> => {
  const { records, broken } = readStore();
  const { results, unavailable: failed } = await settle(
    records,
    async (record) => toWorkspace(record, await identify(record.team_id)),
    (record) => ({ workspace: record.team_id, team_id: record.team_id })
  );
  const workspaces = results.map(({ value }) => value);
  const unavailable: Unavailable[] = [...failed, ...broken.map(({ file, error }) => ({ workspace: file, error }))];
  if (!filter) {
    return { workspaces, unavailable };
  }
  const picked = workspaces.filter((each) => matches(filter, each.workspace, each.team_id, each.team));
  const pickedFailed = unavailable.filter((each) => matches(filter, each.workspace, each.team_id));
  if (picked.length === 0 && pickedFailed.length === 0) {
    const known = [...workspaces, ...unavailable].map((each) => each.workspace);
    throw new Error(
      `No signed-in Slack workspace matches "${filter}". Signed in: ${known.length ? known.join(', ') : 'none'}.`
    );
  }
  return { workspaces: picked, unavailable: pickedFailed };
};

const unreachable = (workspace: Workspace): Omit<Unavailable, 'error'> => ({
  workspace: workspace.workspace,
  team_id: workspace.team_id
});

/**
 * Runs `work` in each workspace `filter` reaches. A workspace whose read fails lands in `unavailable` beside the
 * sign-ins that didn't answer, so one expired sign-in never hides the others.
 */
export const eachWorkspace = async <T>(
  filter: string | undefined,
  work: (workspace: Workspace) => Promise<T>
): Promise<{ results: Array<{ workspace: Workspace; value: T }>; unavailable: Unavailable[] }> => {
  const { workspaces, unavailable } = await signedIn(filter);
  const settled = await settle(workspaces, work, unreachable);
  return {
    results: settled.results.map(({ item, value }) => ({ workspace: item, value })),
    unavailable: [...unavailable, ...settled.unavailable]
  };
};

/** What a Slack link points at. */
export interface SlackLink {
  /** The subdomain of `<domain>.slack.com`; absent for `app.slack.com` links. */
  domain?: string;
  /** The team id an `app.slack.com/client/<team>/…` link carries. */
  team?: string;
  channel: string;
  /** The thread root of a message link: the `thread_ts` a reply link carries, else the message itself. */
  thread_ts?: string;
}

/**
 * Parses `<domain>.slack.com/archives/<channel>[/p<ts>]` and `app.slack.com/client/<team>/<channel>`. Undefined for
 * anything else, a bare channel name or id included.
 */
export const parseSlackUrl = (input: string): SlackLink | undefined => {
  const url = URL.canParse(input) ? new URL(input) : undefined;
  if (!url || !url.hostname.endsWith('.slack.com')) {
    return undefined;
  }
  const client = /^\/client\/(T[A-Z0-9]+)\/([CG][A-Z0-9]+)/i.exec(url.pathname);
  if (client) {
    return { team: client[1], channel: client[2] };
  }
  const archive = /\/archives\/([CG][A-Z0-9]+)(?:\/p(\d+))?/i.exec(url.pathname);
  if (!archive) {
    return undefined;
  }
  // Permalinks drop the decimal: p1767225600000100 → 1767225600.000100.
  const messageTs = archive[2] ? `${archive[2].slice(0, -6)}.${archive[2].slice(-6)}` : undefined;
  return {
    ...(url.hostname === 'app.slack.com' ? {} : { domain: domainOf(url.href) }),
    channel: archive[1],
    ...(messageTs ? { thread_ts: url.searchParams.get('thread_ts') ?? messageTs } : {})
  };
};

/** A channel link, id or `#name` as the id or name a membership lists. */
export const channelKey = (ref: string): string => parseSlackUrl(ref)?.channel ?? ref.trim().replace(/^#/, '');

const CHANNEL_ID = /^[CG][A-Z0-9]+$/;

const probe = async (workspaces: readonly Workspace[], id: string): Promise<Target | undefined> => {
  const [first, ...rest] = workspaces;
  if (!first) {
    return undefined;
  }
  const found = await slack.conversationsInfo(first.team_id, id).catch(() => undefined);
  return found ? { workspace: first, id: found.id, name: found.name } : probe(rest, id);
};

/**
 * Resolves channel references (a link, an id, or a `#name`) to the workspace each lives in. A link or id is probed with
 * `conversations.info`, first in the workspace a link's host or team names (one that names none, as after a rename,
 * looks everywhere), and a channel two workspaces share (Slack Connect) is the first's, in team-id order. A name is
 * looked up in each workspace's membership, listed only when some reference is a name; one two workspaces have is
 * ambiguous.
 */
export const resolveChannels = async (
  refs: readonly string[],
  filter?: string
): Promise<{ targets: Target[]; missing: string[]; ambiguous: Ambiguous[]; unavailable: Unavailable[] }> => {
  const { workspaces, unavailable } = await signedIn(filter);
  const cleaned = refs.map((ref) => ref.trim()).filter(Boolean);
  const listed = cleaned.some((ref) => !CHANNEL_ID.test(channelKey(ref)))
    ? await settle(workspaces, (workspace) => slack.listChannels(workspace.team_id), unreachable)
    : { results: [], unavailable: [] };

  const resolveOne = async (ref: string): Promise<Target | Ambiguous | undefined> => {
    const key = channelKey(ref);
    if (CHANNEL_ID.test(key)) {
      const link = parseSlackUrl(ref);
      const named = workspaces.filter((each) => each.workspace === link?.domain || each.team_id === link?.team);
      return probe(named.length ? named : workspaces, key);
    }
    const found = listed.results.flatMap(({ item, value }) => {
      const channel = value.find((each) => each.name === key);
      return channel ? [{ workspace: item, id: channel.id, name: channel.name }] : [];
    });
    return found.length > 1
      ? { channel: ref, workspaces: found.map(({ workspace }) => workspace.workspace) }
      : found[0];
  };

  const outcomes = await Promise.all(cleaned.map(resolveOne));
  return {
    targets: outcomes.flatMap((outcome) => (outcome && 'id' in outcome ? [outcome] : [])),
    missing: cleaned.flatMap((ref, index) => (outcomes[index] ? [] : [ref])),
    ambiguous: outcomes.flatMap((outcome) => (outcome && 'workspaces' in outcome ? [outcome] : [])),
    unavailable: [...unavailable, ...listed.unavailable]
  };
};

/** One channel reference to its workspace, or an error that says why not: unknown, or in more than one workspace. */
export const resolveChannel = async (ref: string, filter?: string): Promise<Target> => {
  const { targets, ambiguous, unavailable } = await resolveChannels([ref], filter);
  const [target] = targets;
  if (target) {
    return target;
  }
  const [clash] = ambiguous;
  if (clash) {
    throw new Error(
      `#${clash.channel.replace(/^#/, '')} is in more than one Slack workspace (${clash.workspaces.join(', ')}). ` +
        'Pass `workspace`, or the channel link.'
    );
  }
  const unreached = unavailable.length
    ? ` Not reachable: ${unavailable.map((entry) => `${entry.workspace} (${entry.error})`).join('; ')}.`
    : '';
  throw new Error(
    `Channel "${ref}" isn't one you're a member of in any signed-in Slack workspace. Join it in Slack, then try again.${unreached}`
  );
};
