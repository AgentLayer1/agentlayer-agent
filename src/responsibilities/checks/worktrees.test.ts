import { describe, expect, test } from 'bun:test';
import type { WorktreeStatus, WorktreeVerdict } from '@/worktree/setup';
import { settles } from './run';
import { checkWorktrees, type WorktreeReads } from './worktrees';

const tree = (path: string, verdict: WorktreeVerdict): WorktreeStatus => ({
  path,
  isMain: false,
  branch: 'ada/feature',
  head: 'abc1234',
  locked: false,
  missing: false,
  uncommitted: 0,
  unpushed: 0,
  aheadOfBase: 0,
  behindBase: 0,
  merged: verdict === 'deletable',
  squashMerged: false,
  lastCommit: null,
  lastCommitDays: 3,
  verdict
});

const TREES: Record<string, readonly WorktreeStatus[]> = {
  '/src/acme-mono': [
    tree('/src/acme-mono-billing', 'deletable'),
    tree('/src/acme-mono-billing-v2', 'deletable'),
    tree('/src/acme-mono-search', 'uncommitted'),
    tree('/src/acme-mono-dark', 'pushed-unmerged')
  ]
};

const readsOf = (overrides: Partial<WorktreeReads> = {}): WorktreeReads => ({
  repos: () => Object.keys(TREES),
  worktrees: (repo) => TREES[repo] ?? [],
  busy: () => [],
  touchedAt: () => 0,
  ...overrides
});

describe('the worktrees check', () => {
  test('offers the worktrees whose work landed, one card per repo, never one still being worked', async () => {
    const found = await checkWorktrees(readsOf());
    expect(found.note).toBe('2 worktrees can go');
    expect(found.post).toHaveLength(1);
    expect(found.post[0]).toMatchObject({
      title: '2 worktrees in acme-mono can go',
      detail: 'acme-mono-billing, acme-mono-billing-v2'
    });
    expect(found.post[0]?.source).toStartWith('worktrees:acme-mono:');
  });

  test("leaves out one a session used in the last day, matching its folder, not a sibling's name", async () => {
    const found = await checkWorktrees(readsOf({ busy: () => ['/src/acme-mono-billing/packages/api'] }));
    expect(found.post[0]).toMatchObject({ title: '1 worktree in acme-mono can go', detail: 'acme-mono-billing-v2' });
  });

  test('a different set of worktrees is a new card; none left retires it', async () => {
    const both = (await checkWorktrees(readsOf())).post[0]?.source;
    const one = (await checkWorktrees(readsOf({ busy: () => ['/src/acme-mono-billing'] }))).post[0]?.source;
    expect(one).not.toBe(both);
    expect(
      await checkWorktrees(readsOf({ busy: () => ['/src/acme-mono-billing', '/src/acme-mono-billing-v2'] }))
    ).toMatchObject({ post: [], looked: true });
  });

  test('reads no sessions when no worktree could go, and only beneath the ones that could', async () => {
    const asked: (readonly string[])[] = [];
    const busy = (paths: readonly string[]): readonly string[] => {
      asked.push(paths);
      return [];
    };
    await checkWorktrees(readsOf({ worktrees: () => [tree('/src/acme-mono-search', 'uncommitted')], busy }));
    expect(asked).toEqual([]);
    await checkWorktrees(readsOf({ busy }));
    expect(asked).toEqual([['/src/acme-mono-billing', '/src/acme-mono-billing-v2']]);
  });

  test('offers a PR review worktree whatever its verdict, with its branch, once no session used it for a day', async () => {
    const review = (path: string, branch: string, verdict: WorktreeVerdict) => ({ ...tree(path, verdict), branch });
    const trees = [
      tree('/src/acme-mono-billing', 'deletable'),
      review('/src/acme-mono-pr-142', 'ada/pr-142-review', 'uncommitted'),
      review('/src/acme-mono-pr-142-base', 'ada/pr-142-base', 'pushed-unmerged'),
      review('/src/acme-mono-pr-150', 'ada/pr-150-review', 'unpushed'),
      review('/src/acme-mono-pr-review-tool', 'ada/pr-review-tool', 'pushed-unmerged')
    ];
    const found = await checkWorktrees(readsOf({ worktrees: () => trees, busy: () => ['/src/acme-mono-pr-150'] }));
    expect(found.post[0]).toMatchObject({
      title: '3 worktrees in acme-mono can go',
      trigger: 'merged, or from a finished PR review, and no session used them in the last day',
      detail: 'acme-mono-billing, acme-mono-pr-142, acme-mono-pr-142-base'
    });
    expect(found.post[0]?.prompt).toContain('- the PR review worktrees: acme-mono-pr-142, acme-mono-pr-142-base.');
    expect(found.post[0]?.prompt).toContain('- the deletable ones: acme-mono-billing;');
    const running = await checkWorktrees(
      readsOf({ worktrees: () => trees, touchedAt: (path) => (path === '/src/acme-mono-pr-142' ? Date.now() : 0) })
    );
    expect(running.post[0]?.detail, 'a review whose index git wrote in the last day is still running').toBe(
      'acme-mono-billing, acme-mono-pr-142-base, acme-mono-pr-150'
    );
  });

  test("a repo whose worktrees can't be listed keeps its card that waits, and the repos it read settle theirs", async () => {
    const found = await checkWorktrees(
      readsOf({
        repos: () => ['/src/acme-mono', '/src/gone'],
        worktrees: (repo) => {
          if (repo === '/src/gone') {
            throw new Error('not a git repository');
          }
          return TREES[repo] ?? [];
        }
      })
    );
    expect(found.post).toHaveLength(1);
    expect(settles(found, 'worktrees:acme-mono:0000aaaa'), 'an older card of a repo it read').toBe(true);
    expect(settles(found, 'worktrees:gone:0000aaaa'), "the card of the repo it couldn't list").toBe(false);
  });
});
