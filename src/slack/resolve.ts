/**
 * Which workspaces a read reaches, and which workspace a channel lives in. There is no default workspace: a link names
 * its own, a channel id is probed in each, a name is looked up in each, a name more than one workspace has is reported,
 * and a channel a failed workspace might hold is reported as unchecked: never guessed.
 */
import { SlackApiError, type AuthTestResponse } from './api';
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

/** A workspace, or one channel in it, a read couldn't reach, and why: by subdomain when known, else team id or file. */
export interface Unavailable {
  workspace: string;
  team_id?: string;
  channel?: string;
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
export const settle = async <T, R>(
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

// Identity comes from Slack on every read, never a cache: a revoked or replaced sign-in shows as such at once.
const toWorkspace = (record: SlackRecord, identity: AuthTestResponse): Workspace => ({
  workspace: domainOf(identity.url),
  team_id: record.team_id,
  team: identity.team,
  url: identity.url,
  user: identity.user,
  user_id: identity.user_id,
  scope: record.scope,
  expires_at: new Date(record.expires_at * 1000).toISOString(),
  authed_at: record.authed_at
});

interface Inventory {
  workspaces: Workspace[];
  unavailable: Unavailable[];
}

const inventory = async (): Promise<Inventory> => {
  const { records, broken } = readStore();
  const { results, unavailable } = await settle(
    records,
    async (record) => toWorkspace(record, await slack.authTest(record.team_id)),
    (record) => ({ workspace: record.team_id, team_id: record.team_id })
  );
  return {
    workspaces: results.map(({ value }) => value),
    unavailable: [...unavailable, ...broken.map(({ file, error }) => ({ workspace: file, error }))]
  };
};

/**
 * The one sign-in `filter` names: its team id, else its subdomain, else its name. A filter that names none, or a name
 * two teams share, throws with what to pass instead.
 */
const pick = ({ workspaces, unavailable }: Inventory, filter: string): Inventory => {
  const wanted = filter.toLowerCase();
  const labels = [
    (each: Workspace | Unavailable) => each.team_id,
    (each: Workspace | Unavailable) => each.workspace,
    (each: Workspace | Unavailable) => ('team' in each ? each.team : undefined)
  ];
  const tier = labels
    .map((label) => [...workspaces, ...unavailable].filter((each) => label(each)?.toLowerCase() === wanted))
    .find((matched) => matched.length > 0);
  if (!tier) {
    const known = [...workspaces, ...unavailable].map((each) => each.workspace);
    throw new Error(
      `No signed-in Slack workspace matches "${filter}". Signed in: ${known.length ? known.join(', ') : 'none'}.`
    );
  }
  if (tier.length > 1) {
    throw new Error(
      `"${filter}" names more than one Slack workspace (${tier.map((each) => each.team_id ?? each.workspace).join(', ')}). Pass a team id.`
    );
  }
  return {
    workspaces: workspaces.filter((each) => tier.includes(each)),
    unavailable: unavailable.filter((each) => tier.includes(each))
  };
};

/**
 * Every signed-in workspace that answers, in team-id order, narrowed to the one `filter` names when given, and the
 * sign-ins that didn't answer.
 */
export const signedIn = async (filter?: string): Promise<Inventory> => {
  const all = await inventory();
  return filter ? pick(all, filter) : all;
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
const channelKey = (ref: string): string => parseSlackUrl(ref)?.channel ?? ref.trim().replace(/^#/, '');

const CHANNEL_ID = /^[CG][A-Z0-9]+$/;

/** One workspace's answer for one channel: there, not there, or couldn't tell (and why). */
type Look = { target: Target } | { absent: true } | { failed: Unavailable };

const lookById = async (workspace: Workspace, id: string): Promise<Look> => {
  try {
    const channel = await slack.conversationsInfo(workspace.team_id, id);
    return { target: { workspace, id: channel.id, name: channel.name } };
  } catch (error) {
    return error instanceof SlackApiError && error.code === 'channel_not_found'
      ? { absent: true }
      : { failed: { ...unreachable(workspace), error: messageOf(error) } };
  }
};

type Outcome = { target: Target } | { ambiguous: Ambiguous } | { missing: true } | { unchecked: Unavailable[] };

/**
 * Folds each workspace's answer into one outcome. An id is one channel, so its first hit wins (a Slack Connect channel
 * is the same channel in both); a name is found only when exactly one workspace has it and every workspace answered.
 */
const fold = (ref: string, looks: readonly Look[], byName: boolean): Outcome => {
  const hits = looks.flatMap((look) => ('target' in look ? [look.target] : []));
  const failed = looks.flatMap((look) => ('failed' in look ? [look.failed] : []));
  const [first] = hits;
  if (byName && hits.length > 1) {
    return { ambiguous: { channel: ref, workspaces: hits.map((hit) => hit.workspace.workspace) } };
  }
  if (first && (!byName || failed.length === 0)) {
    return { target: first };
  }
  return failed.length > 0 ? { unchecked: failed } : { missing: true };
};

/**
 * Resolves channel references (a link, an id, or a `#name`) to the workspace each lives in. A link reads only from the
 * workspace its host or team names (a host that names no sign-in, as after a rename, is probed everywhere); one that
 * names a different workspace than `filter` throws. Memberships are listed only when some reference is a name.
 * `unchecked` holds the references a failed workspace kept from settling, and `unavailable` why.
 */
export const resolveChannels = async (
  refs: readonly string[],
  filter?: string
): Promise<{
  targets: Target[];
  missing: string[];
  ambiguous: Ambiguous[];
  unchecked: string[];
  unavailable: Unavailable[];
}> => {
  const all = await inventory();
  const scoped = filter ? pick(all, filter) : all;
  const cleaned = refs.map((ref) => ref.trim()).filter(Boolean);
  const listed = cleaned.some((ref) => !CHANNEL_ID.test(channelKey(ref)))
    ? await settle(scoped.workspaces, (workspace) => slack.listChannels(workspace.team_id), unreachable)
    : { results: [], unavailable: [] };

  const resolveOne = async (ref: string): Promise<Outcome> => {
    const key = channelKey(ref);
    if (!CHANNEL_ID.test(key)) {
      const looks = [
        ...listed.results.map(({ item, value }): Look => {
          const channel = value.find((each) => each.name === key);
          return channel ? { target: { workspace: item, id: channel.id, name: channel.name } } : { absent: true };
        }),
        ...[...scoped.unavailable, ...listed.unavailable].map((failed): Look => ({ failed }))
      ];
      return fold(ref, looks, true);
    }
    const link = parseSlackUrl(ref);
    const named = link
      ? [...all.workspaces, ...all.unavailable].find(
          (each) =>
            (link.team !== undefined && each.team_id === link.team) || ('url' in each && each.workspace === link.domain)
        )
      : undefined;
    if (named && filter && ![...scoped.workspaces, ...scoped.unavailable].includes(named)) {
      throw new Error(`${ref} is in Slack workspace ${named.workspace}, not "${filter}".`);
    }
    if (named && !('url' in named)) {
      return { unchecked: [named] };
    }
    const pool = named && 'url' in named ? [named] : scoped.workspaces;
    // In turn, so a hit in the first workspace spends no probe on the rest.
    const looks = await pool.reduce<Promise<Look[]>>(async (done, workspace) => {
      const sofar = await done;
      return sofar.some((look) => 'target' in look) ? sofar : [...sofar, await lookById(workspace, key)];
    }, Promise.resolve([]));
    return fold(ref, [...looks, ...scoped.unavailable.map((failed): Look => ({ failed }))], false);
  };

  const outcomes = await Promise.all(cleaned.map(async (ref) => ({ ref, outcome: await resolveOne(ref) })));
  const failures = [
    ...scoped.unavailable,
    ...listed.unavailable,
    ...outcomes.flatMap(({ outcome }) => ('unchecked' in outcome ? outcome.unchecked : []))
  ];
  return {
    targets: outcomes.flatMap(({ outcome }) => ('target' in outcome ? [outcome.target] : [])),
    missing: outcomes.flatMap(({ ref, outcome }) => ('missing' in outcome ? [ref] : [])),
    ambiguous: outcomes.flatMap(({ outcome }) => ('ambiguous' in outcome ? [outcome.ambiguous] : [])),
    unchecked: outcomes.flatMap(({ ref, outcome }) => ('unchecked' in outcome ? [ref] : [])),
    // One entry per workspace, however many references it failed.
    unavailable: [...new Map(failures.map((each) => [each.workspace, each])).values()]
  };
};

/** One channel reference to its workspace, or an error that says why not: unknown, in several, or unchecked. */
export const resolveChannel = async (ref: string, filter?: string): Promise<Target> => {
  const { targets, ambiguous, unchecked, unavailable } = await resolveChannels([ref], filter);
  const [target] = targets;
  const [clash] = ambiguous;
  if (target) {
    return target;
  }
  if (clash) {
    throw new Error(
      `#${clash.channel.replace(/^#/, '')} is in more than one Slack workspace (${clash.workspaces.join(', ')}). ` +
        'Pass `workspace`, or the channel link.'
    );
  }
  const why = unavailable.map((each) => `${each.workspace} (${each.error})`).join('; ');
  throw new Error(
    unchecked.length > 0
      ? `Couldn't tell where "${ref}" is: ${why}. Pass \`workspace\`, or the channel link.`
      : `Channel "${ref}" isn't one you're a member of in any signed-in Slack workspace. Join it in Slack, then try again.`
  );
};
