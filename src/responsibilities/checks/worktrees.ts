import { configuredRepoPaths, FOLDERS } from '@/config';
import { readSessions } from '@/hosts/sessions';
import type { ProposalInput } from '@/proposals/rules';
import { pluginName } from '@/shared/naming';
import { isInside } from '@/shared/paths';
import { countOf } from '@/shared/utils';
import { listWorktrees, type WorktreeStatus } from '@/worktree/setup';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import type { CheckResult } from './run';

/** How the check reads the machine, so a test can stand in for it. */
export interface WorktreeReads {
  readonly repos: () => readonly string[];
  readonly worktrees: (repo: string) => readonly WorktreeStatus[];
  /** The folders a session ran in over the last day, on any host, read only beneath `paths`. */
  readonly busy: (paths: readonly string[]) => readonly string[];
  /** When git last wrote the worktree's index, in epoch ms; now when that can't be read. */
  readonly touchedAt: (path: string) => number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const MACHINE: WorktreeReads = {
  repos: configuredRepoPaths,
  worktrees: (repo) => listWorktrees({ repoPath: repo }).worktrees,
  busy: (paths) => readSessions({ since: Date.now() - DAY_MS, scopes: paths }).flatMap(({ cwd }) => (cwd ? [cwd] : [])),
  touchedAt: (path) => {
    try {
      const gitDir = /^gitdir:\s*(.+)$/m.exec(readFileSync(resolve(path, '.git'), 'utf8'))?.[1]?.trim() ?? '';
      return statSync(resolve(path, gitDir, 'index')).mtimeMs;
    } catch {
      return Date.now();
    }
  }
};

// Every card of one repo starts with this.
const repoSource = (repo: string): string => `worktrees:${basename(repo)}:`;

// A PR review's own throwaway checkout (`<namespace>/pr-142-review`, and `-base` for its probes): it holds the author's
// commits and the review's probe files, so it never looks merged, and a review ended early leaves it behind.
const REVIEW_BRANCH = /(^|\/)pr-\d+-(review|base)$/;
const isReview = ({ branch }: WorktreeStatus): boolean => REVIEW_BRANCH.test(branch ?? '');

// A review works in its worktree through `git -C` and subshells, never as a session's folder, so the sessions can't show
// one still running: an index git wrote in the last day keeps it.
const reviewLeft = (reads: WorktreeReads, tree: WorktreeStatus): boolean =>
  isReview(tree) && !tree.missing && Date.now() - reads.touchedAt(tree.path) > DAY_MS;

const names = (trees: readonly WorktreeStatus[]): string[] => trees.map(({ path }) => basename(path)).toSorted();

const cardFor = (repo: string, gone: readonly WorktreeStatus[]): ProposalInput => {
  const landed = names(gone.filter((tree) => !isReview(tree)));
  const reviews = names(gone.filter(isReview));
  const all = [...landed, ...reviews];
  return {
    source: `${repoSource(repo)}${createHash('sha256').update(all.toSorted().join('\n')).digest('hex').slice(0, 8)}`,
    title: `${countOf(gone.length, 'worktree')} in ${basename(repo)} can go`,
    trigger: `${[landed.length ? 'merged' : '', reviews.length ? 'from a finished PR review' : ''].filter(Boolean).join(', or ')}, and no session used ${gone.length === 1 ? 'it' : 'them'} in the last day`,
    quote: '',
    detail: all.join(', '),
    reach: 'Shows each worktree and asks before removing any; a review worktree goes with its branch, the others keep theirs unless you say otherwise.',
    estimate: '5m',
    due: '',
    folder: FOLDERS.HOME,
    prompt: [
      `Use /${pluginName()}:setup-worktree to audit the worktrees of ${repo}, checking again that no session is in them, and offer to tear down:`,
      ...(landed.length ? [`- the deletable ones: ${landed.join(', ')};`] : []),
      ...(reviews.length
        ? [
            `- the PR review worktrees: ${reviews.join(', ')}. Each holds only the PR author's pushed commits and the review's own probe files. In each, delete exactly the untracked files \`git status --porcelain\` lists, then remove it with \`force: true\` and \`deleteBranch: true\`. A tracked file changed there means someone worked in it: leave that one and say so.`,
            `Also offer the PR review branches no worktree holds any more: \`git -C ${repo} for-each-ref --format='%(refname:short) %(worktreepath)' 'refs/heads/*/pr-*-review' 'refs/heads/*/pr-*-base'\`, the ones with no path.`
          ]
        : [])
    ].join('\n')
  };
};

/**
 * A card per configured repo with worktrees whose work already landed, or that a PR review left behind, and that no
 * session used in the last day; a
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
      const deletable = reads
        .worktrees(repo)
        .filter((tree) => !tree.isMain && (tree.verdict === 'deletable' || reviewLeft(reads, tree)));
      return { repo, deletable, read: true };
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
