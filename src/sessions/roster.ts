import { FOLDERS } from '@/config';
import { readRunner } from '@/heartbeat/view';
import { scanSessions } from '@/hosts/sessions';
import { LIVE_STATE, readLive, type LiveSession, type LiveState } from '@/live/live';
import { env } from '@/shared/env';
import { listWorktrees, type WorktreeStatus } from '@/worktree/setup';
import { existsSync } from 'node:fs';
import { dirname, sep } from 'node:path';
import { sessionInfo, type SessionInfo } from './info';

/** The roster's groups, in the order it shows them: what waits on the operator first. */
export const ROSTER_GROUP = {
  needsYou: 'needs-you',
  working: 'working',
  review: 'review',
  quieter: 'quieter'
} as const;
export type RosterGroup = (typeof ROSTER_GROUP)[keyof typeof ROSTER_GROUP];

/** What a session's last checkpoint said: a decision waits on the operator, work is in progress, or nothing is left. */
export const CHECKPOINT_STATE = { waiting: 'waiting', open: 'open', done: 'done' } as const;
export type CheckpointState = (typeof CHECKPOINT_STATE)[keyof typeof CHECKPOINT_STATE];

const GROUP_ORDER: readonly RosterGroup[] = Object.values(ROSTER_GROUP);

/** One session: facts read from its transcript, its live file and its folder's git, never a verdict on it. */
export interface RosterRow {
  readonly host: string;
  readonly id: string;
  readonly title: string | null;
  readonly folder: string | null;
  readonly branch: string | null;
  /** When it was last active, from its transcript, else its live file's beat. */
  readonly lastActive: string;
  /** What its own hooks say it is doing now, when it is open: `working`, `waiting-input`, `needs-permission` or `idle`. */
  readonly live: LiveState | null;
  /** The operator's latest prompt there. */
  readonly ask: string | null;
  /** The next step its last checkpoint named: inferred from the transcript, and stale once more turns followed it. */
  readonly next: string | null;
  /** Its last checkpoint: a decision waiting on the operator (★), work in progress (▶), or neither, and the prompts since. */
  readonly checkpoint: { readonly state: CheckpointState; readonly promptsSince: number } | null;
  /** Things to know before closing it: its folder is gone, local edits, unpushed commits, its branch merged, a shared worktree. */
  readonly facts: readonly string[];
  readonly resume: string | null;
  /** The heartbeat's runner, the home's own session. */
  readonly runner: boolean;
  readonly group: RosterGroup;
}

export interface Roster {
  readonly hours: number;
  readonly rows: readonly RosterRow[];
  /** Session files in the window that couldn't be read, so an empty group is never taken for nothing there. */
  readonly unread: number;
}

/** A session's folder in git: the worktree of its own it sits in (never a main checkout), and what to know about it. */
export interface FolderLook {
  readonly worktree: string | null;
  readonly facts: readonly string[];
}

/** Looks at a folder, reading each repository once. */
export type FolderFacts = (folder: string) => FolderLook;

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

const oneLine = (text: string | null | undefined, limit: number): string | null => {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim();
  return flat ? (flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat) : null;
};

// The checkpoint's `▶` (now) or `▷ next:` line, the step it said comes next.
const nextOf = (info: SessionInfo): string | null =>
  oneLine(
    info.last_checkpoint
      ?.split('\n')
      .find((line) => /^(?:▷ next:|▶ )/.test(line))
      ?.replace(/^(?:▷ next:|▶ )\s*/, ''),
    160
  );

const checkpointOf = (info: SessionInfo): RosterRow['checkpoint'] =>
  info.last_checkpoint === null || info.turns_since_checkpoint === null
    ? null
    : {
        state: /^★ /m.test(info.last_checkpoint)
          ? CHECKPOINT_STATE.waiting
          : /^▶ /m.test(info.last_checkpoint)
            ? CHECKPOINT_STATE.open
            : CHECKPOINT_STATE.done,
        promptsSince: info.turns_since_checkpoint
      };

const groupOf = (live: LiveState | null, facts: readonly string[]): RosterGroup =>
  live === LIVE_STATE.needsPermission || live === LIVE_STATE.waitingInput
    ? ROSTER_GROUP.needsYou
    : live === LIVE_STATE.working
      ? ROSTER_GROUP.working
      : live === null && facts.length > 0
        ? ROSTER_GROUP.review
        : ROSTER_GROUP.quieter;

const keyOf = (host: string, id: string): string => `${host}:${id}`;

interface RosterInput {
  readonly infos: readonly SessionInfo[];
  readonly live: readonly LiveSession[];
  readonly runnerSession: string | null;
  readonly folderFacts: FolderFacts;
}

/**
 * The sessions grouped: Needs you (open and waiting on a permission or an answer), Working (open and working), Review
 * before closing (closed, with something in its folder to look at first) and Quieter (the rest). A session open with no
 * transcript in the window still shows. Two sessions in one folder each say so.
 */
export const groupRoster = ({ infos, live, runnerSession, folderFacts }: RosterInput): RosterRow[] => {
  const liveBy = new Map(live.map((session) => [keyOf(session.host, session.sessionId), session]));
  const known = new Set(infos.map((info) => keyOf(info.host, info.session_id)));
  const looks = new Map(
    infos.map((info) => [keyOf(info.host, info.session_id), info.cwd ? folderFacts(info.cwd) : null])
  );
  const worktrees = [...looks.values()].flatMap((look) => (look?.worktree ? [look.worktree] : []));
  const shared = (worktree: string | null | undefined): string[] => {
    const others = worktree ? worktrees.filter((other) => other === worktree).length - 1 : 0;
    return others > 0 ? [`${plural(others, 'other session')} in this worktree`] : [];
  };
  const fromTranscript = infos.map((info): RosterRow => {
    const state = liveBy.get(keyOf(info.host, info.session_id))?.state ?? null;
    const look = looks.get(keyOf(info.host, info.session_id));
    const facts = [...(look?.facts ?? []), ...shared(look?.worktree)];
    return {
      host: info.host,
      id: info.session_id,
      title: oneLine(info.title ?? info.first_user_msg, 90),
      folder: info.cwd,
      branch: info.git_branch,
      lastActive: info.last_active,
      live: state,
      ask: oneLine(info.recent_user_msgs.at(-1), 160),
      next: nextOf(info),
      checkpoint: checkpointOf(info),
      facts,
      resume: info.resume,
      runner: info.session_id === runnerSession,
      group: groupOf(state, facts)
    };
  });
  const liveOnly = live
    .filter((session) => !known.has(keyOf(session.host, session.sessionId)))
    .map(
      (session): RosterRow => ({
        host: session.host,
        id: session.sessionId,
        title: null,
        folder: null,
        branch: null,
        lastActive: session.beat,
        live: session.state,
        ask: null,
        next: null,
        checkpoint: null,
        facts: [],
        resume: null,
        runner: session.sessionId === runnerSession,
        group: groupOf(session.state, [])
      })
    );
  return [...fromTranscript, ...liveOnly].toSorted(
    (first, second) =>
      GROUP_ORDER.indexOf(first.group) - GROUP_ORDER.indexOf(second.group) ||
      Date.parse(second.lastActive) - Date.parse(first.lastActive)
  );
};

/** What git says about one worktree of a session's own, as facts. */
export const worktreeFacts = (worktree: WorktreeStatus, baseRef: string): string[] => {
  // Its own commits no remote has: in a repo with no remote, the base's history counts as unpushed too.
  const unpushed = Math.min(worktree.unpushed, worktree.aheadOfBase);
  return [
    ...(worktree.uncommitted > 0 ? [plural(worktree.uncommitted, 'local edit')] : []),
    ...(unpushed > 0 ? [plural(unpushed, 'unpushed commit')] : []),
    // Merged, squash-merged or never committed to: git can't tell a landed branch from an empty one, so it says neither.
    ...(worktree.branch && worktree.verdict === 'deletable'
      ? [`nothing on ${worktree.branch} that ${baseRef} lacks`]
      : [])
  ];
};

// The worktree a folder sits in: the deepest worktree path that is the folder or holds it.
const worktreeOf = (folder: string, worktrees: readonly WorktreeStatus[]): WorktreeStatus | undefined =>
  worktrees
    .filter((worktree) => folder === worktree.path || folder.startsWith(`${worktree.path}${sep}`))
    .toSorted((first, second) => second.path.length - first.path.length)[0];

interface Repo {
  readonly baseRef: string;
  readonly worktrees: readonly WorktreeStatus[];
}

const NOTHING: FolderLook = { worktree: null, facts: [] };

/**
 * Reads each repository's worktrees once, however many sessions ran in it. A main checkout says nothing, since its edits
 * belong to no one session, and nor does a folder outside git.
 */
export const gitFolderFacts = (): FolderFacts => {
  const repos: Repo[] = [];
  const outside = new Set<string>();
  const repoOf = (folder: string): Repo | null => {
    const known = repos.find((repo) => worktreeOf(folder, repo.worktrees) !== undefined);
    if (known || outside.has(folder)) {
      return known ?? null;
    }
    try {
      const { baseRef, worktrees } = listWorktrees({ repoPath: folder });
      const repo = { baseRef, worktrees };
      repos.push(repo);
      return repo;
    } catch {
      outside.add(folder);
      return null;
    }
  };
  return (folder) => {
    if (!existsSync(folder)) {
      return { worktree: null, facts: ['its folder is gone'] };
    }
    const repo = repoOf(folder);
    const worktree = repo ? worktreeOf(folder, repo.worktrees) : undefined;
    return repo && worktree && !worktree.isMain
      ? { worktree: worktree.path, facts: worktreeFacts(worktree, repo.baseRef) }
      : NOTHING;
  };
};

/** The home and the code tree beside it, as the attention radar scopes its sessions. */
const homeScopes = (): string[] => {
  const code = env('AGENT_CODE_PATH');
  return [...new Set([FOLDERS.HOME, ...(code ? [dirname(code)] : [])])];
};

/** `sessions roster`: this home's sessions over the last `hours`, read on this machine, with no network. */
export const readRoster = (hours: number, now = Date.now()): Roster => {
  const { sessions, unread } = scanSessions({ since: now - hours * 3_600_000, scopes: homeScopes() });
  const infos = sessions.map((session) => sessionInfo(session, now)).filter((info) => info.user_turns > 0);
  return {
    hours,
    rows: groupRoster({
      infos,
      live: readLive(new Date(now)),
      runnerSession: readRunner()?.session ?? null,
      folderFacts: gitFolderFacts()
    }),
    unread: unread.length
  };
};
