/**
 * Which workspaces a read reaches, and which workspace a channel lives in. There is no default workspace: a link names
 * its own by its host, a channel id is probed in each until one has it, a name is looked up in each, and a name that
 * more than one workspace has is reported, never guessed.
 */
import type { AuthTestResponse } from './api';
import * as slack from './client';
import { readStore } from './store';
import type { SlackChannel } from './types';

/** A signed-in workspace, labelled from `auth.test`. */
export interface Workspace {
  /** Its Slack subdomain (`acme` for acme.slack.com): how every result names the workspace. */
  workspace: string;
  team_id: string;
  team: string;
  url: string;
  user: string;
  user_id: string;
}

/** A workspace a read couldn't reach, and why. */
export interface Unavailable {
  workspace: string;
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

const domainOf = (url: string): string => new URL(url).hostname.split('.')[0] ?? url;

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

const matches = (workspace: Workspace, filter: string): boolean =>
  [workspace.workspace, workspace.team_id, workspace.team].some((label) => label.toLowerCase() === filter.toLowerCase());

/**
 * Every signed-in workspace that answers, in team-id order, narrowed to `filter` (a subdomain, team id or name) when
 * one is given, and the sign-ins that didn't answer. A filter that matches nothing throws, naming what is signed in.
 */
export const signedIn = async (filter?: string): Promise<{ workspaces: Workspace[]; unavailable: Unavailable[] }> => {
  const { records, broken } = readStore();
  const settled = await Promise.all(
    records.map(async (record) => {
      try {
        const identity = await identify(record.team_id);
        return {
          ok: true as const,
          workspace: {
            workspace: domainOf(identity.url),
            team_id: record.team_id,
            team: identity.team,
            url: identity.url,
            user: identity.user,
            user_id: record.user_id
          }
        };
      } catch (error) {
        return { ok: false as const, failed: { workspace: record.team_id, error: messageOf(error) } };
      }
    })
  );
  const workspaces = settled.flatMap((entry) => (entry.ok ? [entry.workspace] : []));
  const unavailable = [
    ...settled.flatMap((entry) => (entry.ok ? [] : [entry.failed])),
    ...broken.map(({ file, error }) => ({ workspace: file, error }))
  ];
  if (!filter) {
    return { workspaces, unavailable };
  }
  const picked = workspaces.filter((workspace) => matches(workspace, filter));
  const pickedFailed = unavailable.filter((entry) => entry.workspace.toLowerCase() === filter.toLowerCase());
  if (picked.length === 0 && pickedFailed.length === 0) {
    const known = [...workspaces.map((workspace) => workspace.workspace), ...unavailable.map((entry) => entry.workspace)];
    throw new Error(
      `No signed-in Slack workspace matches "${filter}". Signed in: ${known.length ? known.join(', ') : 'none'}.`
    );
  }
  return { workspaces: picked, unavailable: pickedFailed };
};

/**
 * Runs `work` in each workspace `filter` reaches. A workspace whose read fails lands in `unavailable` beside the
 * sign-ins that didn't answer, so one expired sign-in never hides the others.
 */
export const eachWorkspace = async <T>(
  filter: string | undefined,
  work: (workspace: Workspace) => Promise<T>
): Promise<{ results: Array<{ workspace: Workspace; value: T }>; unavailable: Unavailable[] }> => {
  const { workspaces, unavailable } = await signedIn(filter);
  const settled = await Promise.all(
    workspaces.map(async (workspace) => {
      try {
        return { ok: true as const, workspace, value: await work(workspace) };
      } catch (error) {
        return { ok: false as const, failed: { workspace: workspace.workspace, error: messageOf(error) } };
      }
    })
  );
  return {
    results: settled.flatMap((entry) => (entry.ok ? [{ workspace: entry.workspace, value: entry.value }] : [])),
    unavailable: [...unavailable, ...settled.flatMap((entry) => (entry.ok ? [] : [entry.failed]))]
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
  const domain = url.hostname === 'app.slack.com' ? undefined : url.hostname.split('.')[0];
  // Permalinks drop the decimal: p1767225600000100 → 1767225600.000100.
  const messageTs = archive[2] ? `${archive[2].slice(0, -6)}.${archive[2].slice(-6)}` : undefined;
  return {
    ...(domain ? { domain } : {}),
    channel: archive[1],
    ...(messageTs ? { thread_ts: url.searchParams.get('thread_ts') ?? messageTs } : {})
  };
};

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
 * Resolves channel references (a link, an id, or a `#name`) to the workspace each lives in. A link's workspace is the
 * one its host or team names; one that names no signed-in workspace (a renamed one) is probed like a bare id, and a
 * channel two workspaces share (Slack Connect) is the first's, in team-id order.
 */
export const resolveChannels = async (
  refs: readonly string[],
  filter?: string
): Promise<{ targets: Target[]; missing: string[]; ambiguous: Ambiguous[]; unavailable: Unavailable[] }> => {
  const { workspaces, unavailable } = await signedIn(filter);
  const memberships = new Map<string, Promise<SlackChannel[]>>();
  const membershipOf = (workspace: Workspace): Promise<SlackChannel[]> => {
    const listed = memberships.get(workspace.team_id) ?? slack.listChannels(workspace.team_id).catch(() => []);
    memberships.set(workspace.team_id, listed);
    return listed;
  };

  const resolved = await Promise.all(
    refs
      .map((ref) => ref.trim())
      .filter(Boolean)
      .map(async (ref) => {
        const link = parseSlackUrl(ref);
        const bare = ref.replace(/^#/, '');
        const id = link?.channel ?? (CHANNEL_ID.test(bare) ? bare : undefined);
        if (id) {
          const named = workspaces.filter(
            (workspace) => workspace.workspace === link?.domain || workspace.team_id === link?.team
          );
          const target = await probe(named.length ? named : workspaces, id);
          return target ? { ref, target } : { ref, missing: true as const };
        }
        const having = await Promise.all(
          workspaces.map(async (workspace) => ({
            workspace,
            channel: (await membershipOf(workspace)).find((channel) => channel.name === bare)
          }))
        );
        const found = having.flatMap(({ workspace, channel }) => (channel ? [{ workspace, channel }] : []));
        if (found.length > 1) {
          return { ref, ambiguous: found.map(({ workspace }) => workspace.workspace) };
        }
        const [only] = found;
        return only
          ? { ref, target: { workspace: only.workspace, id: only.channel.id, name: only.channel.name } }
          : { ref, missing: true as const };
      })
  );

  const targets = resolved.flatMap((entry) => ('target' in entry && entry.target ? [entry.target] : []));
  return {
    targets: targets.filter(
      (target, index) =>
        targets.findIndex(
          (other) => other.id === target.id && other.workspace.team_id === target.workspace.team_id
        ) === index
    ),
    missing: resolved.flatMap((entry) => ('missing' in entry ? [entry.ref] : [])),
    ambiguous: resolved.flatMap((entry) =>
      'ambiguous' in entry && entry.ambiguous ? [{ channel: entry.ref, workspaces: entry.ambiguous }] : []
    ),
    unavailable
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
