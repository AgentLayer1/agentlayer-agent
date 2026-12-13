import { configuredRepoPaths, FOLDERS } from '@/config';
import { readSessions } from '@/hosts/sessions';
import type { ProposalInput } from '@/proposals/rules';
import { pluginName } from '@/shared/naming';
import { isInside } from '@/shared/paths';
import { countOf } from '@/shared/utils';
import { listWorktrees, type WorktreeStatus } from '@/worktree/setup';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { CheckResult } from './run';

/** How the check reads the machine, so a test can stand in for it. */
export interface WorktreeReads {
  readonly repos: () => readonly string[];
  readonly worktrees: (repo: string) => readonly WorktreeStatus[];
  /** The folders a session ran in over the last day, on any host, read only beneath `paths`. */
  readonly busy: (paths: readonly string[]) => readonly string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

const MACHINE: WorktreeReads = {
  repos: configuredRepoPaths,
  worktrees: (repo) => listWorktrees({ repoPath: repo }).worktrees,
  busy: (paths) => readSessions({ since: Date.now() - DAY_MS, scopes: paths }).flatMap(({ cwd }) => (cwd ? [cwd] : []))
};

// Every card of one repo starts with this.
const repoSource = (repo: string): string => `worktrees:${basename(repo)}:`;

const cardFor = (repo: string, gone: readonly WorktreeStatus[]): ProposalInput => {
  const names = gone.map(({ path }) => basename(path)).toSorted();
  return {
    source: `${repoSource(repo)}${createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 8)}`,
    title: `${countOf(gone.length, 'worktree')} in ${basename(repo)} can go`,
    trigger: `Merged, and no session used ${gone.length === 1 ? 'it' : 'them'} in the last day`,
    quote: '',
    detail: names.join(', '),
    reach: 'Shows each worktree and asks before removing any; keeps the branches unless you say otherwise.',
    estimate: '5m',
    due: '',
    folder: FOLDERS.HOME,
    prompt: `Use /${pluginName()}:setup-worktree to audit the worktrees of ${repo} and offer to tear down the deletable ones (${names.join(', ')}), checking again that no session is in them first.`
  };
};

/**
 * A card per configured repo with worktrees whose work already landed and that no session used in the last day; a
 * repo whose worktrees can't be listed keeps its card that waits. Sessions are read only when a worktree could go, and
 * only beneath it.
 */
export const checkWorktrees = async (reads: WorktreeReads = MACHINE): Promise<CheckResult> => {
  const repos = reads.repos();
  if (!repos.length) {
    return { note: 'no code repo is configured (AGENT_CODE_PATH, AGENT_GIT_REPOS)', post: [], looked: false };
  }
  const listed = repos.map((repo) => {
    try {
      return { repo, deletable: reads.worktrees(repo).filter((tree) => tree.verdict === 'deletable'), read: true };
    } catch {
      return { repo, deletable: [], read: false };
    }
  });
  const candidates = listed.flatMap(({ deletable }) => deletable.map(({ path }) => path));
  const busy = candidates.length ? reads.busy(candidates) : [];
  const gone = listed.map(({ repo, deletable }) => ({
    repo,
    trees: deletable.filter((tree) => !busy.some((cwd) => isInside(cwd, tree.path)))
  }));
  const post = gone.flatMap(({ repo, trees }) => (trees.length ? [cardFor(repo, trees)] : []));
  const count = gone.reduce((sum, { trees }) => sum + trees.length, 0);
  return {
    note: count ? `${countOf(count, 'worktree')} can go` : 'no worktree is ready to remove',
    post,
    looked: listed.some(({ read }) => read),
    unread: listed.filter(({ read }) => !read).map(({ repo }) => repoSource(repo))
  };
};
