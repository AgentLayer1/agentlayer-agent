import { configuredRepoPaths, FOLDERS } from '@/config';
import { readSessions } from '@/hosts/sessions';
import type { ProposalInput } from '@/proposals/rules';
import { pluginName } from '@/shared/naming';
import { listWorktrees, type WorktreeStatus } from '@/worktree/setup';
import { createHash } from 'node:crypto';
import { basename, sep } from 'node:path';
import type { CheckResult } from './run';

/** How the check reads the machine, so a test can stand in for it. */
export interface WorktreeReads {
  readonly repos: () => readonly string[];
  readonly worktrees: (repo: string) => readonly WorktreeStatus[];
  /** The folders a session ran in over the last day, on any host. */
  readonly busy: () => readonly string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

const MACHINE: WorktreeReads = {
  repos: configuredRepoPaths,
  worktrees: (repo) => listWorktrees({ repoPath: repo }).worktrees,
  busy: () => readSessions({ since: Date.now() - DAY_MS, scopes: null }).flatMap(({ cwd }) => (cwd ? [cwd] : []))
};

// In use when a session ran in it or beneath it; `acme-billing` never claims `acme-billing-v2`.
const inUse = (path: string, busy: readonly string[]): boolean =>
  busy.some((cwd) => cwd === path || cwd.startsWith(`${path}${sep}`));

const cardFor = (repo: string, gone: readonly WorktreeStatus[]): ProposalInput => {
  const names = gone.map(({ path }) => basename(path)).toSorted();
  return {
    source: `worktrees:${basename(repo)}:${createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 8)}`,
    title: `${gone.length} worktree${gone.length === 1 ? '' : 's'} in ${basename(repo)} can go`,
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
 * repo whose worktrees can't be listed keeps what waits.
 */
export const checkWorktrees = async (reads: WorktreeReads = MACHINE): Promise<CheckResult> => {
  const repos = reads.repos();
  if (!repos.length) {
    return { line: 'quiet: no code repo is configured (AGENT_CODE_PATH, AGENT_GIT_REPOS)', post: [], keep: 'all' };
  }
  const busy = reads.busy();
  const listed = repos.map((repo) => {
    try {
      return {
        repo,
        gone: reads.worktrees(repo).filter((tree) => tree.verdict === 'deletable' && !inUse(tree.path, busy)),
        read: true
      };
    } catch {
      return { repo, gone: [], read: false };
    }
  });
  const post = listed.flatMap(({ repo, gone }) => (gone.length ? [cardFor(repo, gone)] : []));
  const keep = listed.every(({ read }) => read) ? [] : 'all';
  const count = listed.reduce((sum, { gone }) => sum + gone.length, 0);
  return post.length
    ? { line: `changed: ${count} worktree${count === 1 ? '' : 's'} can go`, post, keep }
    : { line: 'quiet: no worktree is ready to remove', post, keep };
};
