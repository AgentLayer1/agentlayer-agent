import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listWorktrees, removeWorktree, setupWorktree, type WorktreeStatus } from './setup';

/**
 * Verdict matrix for `listWorktrees`, against a real temp repo with a bare origin: one worktree
 * per lifecycle state (merged, squash-merged, dirty, unpushed, pushed-in-review, missing dir, base branch).
 */
describe('listWorktrees', () => {
  let root: string;
  let repo: string;
  let listed: ReturnType<typeof listWorktrees>;

  const run = (cwd: string, args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  const commitFile = (cwd: string, file: string, content: string, message: string) => {
    writeFileSync(join(cwd, file), content);
    run(cwd, ['add', '.']);
    run(cwd, ['commit', '-m', message]);
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'agentlayer-worktree-list-'));
    const origin = join(root, 'origin.git');
    execFileSync('git', ['init', '--bare', origin], { encoding: 'utf8' });

    repo = join(root, 'repo');
    execFileSync('git', ['init', '-b', 'main', repo], { encoding: 'utf8' });
    run(repo, ['config', 'user.email', 'test@example.com']);
    run(repo, ['config', 'user.name', 'Test']);
    run(repo, ['config', 'commit.gpgsign', 'false']);
    commitFile(repo, 'README.md', 'hello\n', 'initial');
    run(repo, ['remote', 'add', 'origin', origin]);
    run(repo, ['push', '-u', 'origin', 'main']);

    // merged: branch commit landed in main via a regular merge.
    const merged = join(root, 'repo-merged');
    run(repo, ['worktree', 'add', merged, '-b', 'feat-merged']);
    commitFile(merged, 'merged.txt', 'merged\n', 'merged work');
    run(repo, ['merge', '--no-ff', 'feat-merged', '-m', 'merge feat-merged']);

    // squash-merged: same patch landed in main as a different commit.
    const squash = join(root, 'repo-squash');
    run(repo, ['worktree', 'add', squash, '-b', 'feat-squash']);
    commitFile(squash, 'squash.txt', 'squash\n', 'squash work');
    run(repo, ['merge', '--squash', 'feat-squash']);
    run(repo, ['commit', '-m', 'squash feat-squash']);
    run(repo, ['push', 'origin', 'main']);

    // dirty: an untracked file blocks everything else.
    const dirty = join(root, 'repo-dirty');
    run(repo, ['worktree', 'add', dirty, '-b', 'feat-dirty']);
    writeFileSync(join(dirty, 'wip.txt'), 'wip\n');

    // unpushed: a commit on no remote, not merged.
    const unpushed = join(root, 'repo-unpushed');
    run(repo, ['worktree', 'add', unpushed, '-b', 'feat-unpushed']);
    commitFile(unpushed, 'unpushed.txt', 'unpushed\n', 'unpushed work');

    // pushed-unmerged: safe on the remote, awaiting merge.
    const review = join(root, 'repo-review');
    run(repo, ['worktree', 'add', review, '-b', 'feat-review']);
    commitFile(review, 'review.txt', 'review\n', 'review work');
    run(review, ['push', '-u', 'origin', 'feat-review']);

    // missing: registered in git but the directory is gone.
    const gone = join(root, 'repo-gone');
    run(repo, ['worktree', 'add', gone, '-b', 'feat-gone']);
    rmSync(gone, { recursive: true, force: true });

    // base: a checkout of a conventional base branch with nothing beyond main.
    run(repo, ['worktree', 'add', join(root, 'repo-master'), '-b', 'master']);
    listed = listWorktrees({ repoPath: repo });
  }, 30_000);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const byBranch = (result: ReturnType<typeof listWorktrees>, branch: string): WorktreeStatus => {
    const entry = result.worktrees.find((worktree) => worktree.branch === branch);
    if (!entry) {
      throw new Error(`No worktree for branch ${branch}`);
    }
    return entry;
  };

  test('measures against the remote-tracking base and flags the main checkout', () => {
    expect(listed.baseRef).toBe('origin/main');
    expect(listed.mainCheckout).toBe(run(repo, ['rev-parse', '--show-toplevel']));
    expect(byBranch(listed, 'main').verdict).toBe('main');
    expect(listed.worktrees).toHaveLength(8);
  });

  test('a regularly merged branch is deletable', () => {
    const entry = byBranch(listed, 'feat-merged');
    expect(entry.merged).toBe(true);
    expect(entry.verdict).toBe('deletable');
  });

  test('a squash-merged branch is deletable via cherry equivalence', () => {
    const entry = byBranch(listed, 'feat-squash');
    expect(entry.merged).toBe(false);
    expect(entry.squashMerged).toBe(true);
    expect(entry.verdict).toBe('deletable');
    // The raw commit is on no remote — remove_worktree would still gate on force.
    expect(entry.unpushed).toBe(1);
  });

  test('uncommitted changes outrank every other state', () => {
    const entry = byBranch(listed, 'feat-dirty');
    expect(entry.uncommitted).toBe(1);
    expect(entry.verdict).toBe('uncommitted');
  });

  test('committed-but-unpushed work is flagged', () => {
    const entry = byBranch(listed, 'feat-unpushed');
    expect(entry.unpushed).toBe(1);
    expect(entry.aheadOfBase).toBe(1);
    expect(entry.verdict).toBe('unpushed');
  });

  test('pushed but unmerged reads as in review', () => {
    const entry = byBranch(listed, 'feat-review');
    expect(entry.unpushed).toBe(0);
    expect(entry.merged).toBe(false);
    expect(entry.verdict).toBe('pushed-unmerged');
  });

  test('a registered worktree whose directory is gone reads as missing', () => {
    const entry = byBranch(listed, 'feat-gone');
    expect(entry.missing).toBe(true);
    expect(entry.verdict).toBe('missing');
  });

  test('a base-branch worktree is never deletable, even with nothing beyond the base', () => {
    const entry = byBranch(listed, 'master');
    expect(entry.aheadOfBase).toBe(0);
    expect(entry.verdict).toBe('base');
  });

  test('remove_worktree refuses a base-branch worktree and leaves it and its branch in place', async () => {
    const path = join(root, 'repo-master');
    await expect(removeWorktree({ worktreePath: path, deleteBranch: true, force: true })).rejects.toThrow(
      /master base branch/
    );
    expect(existsSync(path)).toBe(true);
    expect(run(repo, ['branch', '--list', 'master'])).toContain('master');
  });

  test('remove_worktree never removes uncommitted work, even when forced', async () => {
    const path = join(root, 'repo-dirty');
    const result = await removeWorktree({ worktreePath: path, deleteBranch: true, force: true });
    expect(result).toMatchObject({ status: 'blocked-uncommitted', removed: false });
    expect(readFileSync(join(path, 'wip.txt'), 'utf8')).toBe('wip\n');
  });

  test('remove_worktree refuses the main checkout and a folder that is not a registered worktree', async () => {
    await expect(removeWorktree({ worktreePath: repo, force: true })).rejects.toThrow(/main checkout/);
    const inside = join(repo, 'docs');
    mkdirSync(inside, { recursive: true });
    await expect(removeWorktree({ worktreePath: inside, force: true })).rejects.toThrow(/Not a registered worktree/);
    expect(existsSync(inside)).toBe(true);
  });

  test('reports last-commit recency', () => {
    const entry = byBranch(listed, 'feat-merged');
    expect(entry.lastCommit).not.toBeNull();
    expect(entry.lastCommitDays).toBe(0);
  });

  test('works when pointed at a worktree instead of the main checkout', () => {
    const result = listWorktrees({ repoPath: join(root, 'repo-merged') });
    expect(result.mainCheckout).toBe(run(repo, ['rev-parse', '--show-toplevel']));
    expect(result.worktrees).toHaveLength(8);
  });
});

describe('setupWorktree', () => {
  let root: string;

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test('copies gitignored local files, never a file the branch tracks', async () => {
    root = mkdtempSync(join(tmpdir(), 'agentlayer-worktree-setup-'));
    const repo = join(root, 'repo');
    const run = (args: string[]) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    mkdirSync(repo);
    run(['init', '-b', 'main']);
    run(['config', 'user.email', 'test@example.com']);
    run(['config', 'user.name', 'Test']);
    run(['config', 'commit.gpgsign', 'false']);
    writeFileSync(join(repo, '.gitignore'), '.env\n');
    writeFileSync(join(repo, '.env.example'), 'API_KEY=\n');
    run(['add', '.']);
    run(['commit', '-m', 'initial']);
    writeFileSync(join(repo, '.env'), 'API_KEY=local\n');
    writeFileSync(join(repo, '.env.example'), 'API_KEY=edited-in-main\n');

    const result = await setupWorktree({ repoPath: repo, branch: 'test/copy-locals', slug: 'copy' });

    expect(result.copied).toEqual(['.env']);
    expect(readFileSync(join(result.worktreePath, '.env'), 'utf8')).toBe('API_KEY=local\n');
    expect(readFileSync(join(result.worktreePath, '.env.example'), 'utf8')).toBe('API_KEY=\n');
  });

  test("a branch only on origin is checked out under its own name, at its head, and tracks it", async () => {
    const repo = join(root, 'repo');
    const run = (cwd: string, args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const origin = join(root, 'origin.git');
    execFileSync('git', ['init', '--bare', '-b', 'main', origin], { encoding: 'utf8' });
    run(repo, ['remote', 'add', 'origin', origin]);
    run(repo, ['push', 'origin', 'main']);
    // The PR's branch, made on GitHub (here: pushed from a scratch clone), never existed locally.
    const web = join(root, 'web');
    execFileSync('git', ['clone', '-q', origin, web], { encoding: 'utf8' });
    run(web, ['config', 'user.email', 'ada@example.com']);
    run(web, ['config', 'user.name', 'Ada']);
    run(web, ['switch', '-c', 'ada-patch-1']);
    writeFileSync(join(web, 'README.md'), '# Title\n');
    run(web, ['add', '.']);
    run(web, ['commit', '-m', 'Retitle']);
    run(web, ['push', '-q', 'origin', 'ada-patch-1']);
    run(repo, ['fetch', '-q', 'origin']);

    const result = await setupWorktree({ repoPath: repo, branch: 'ada-patch-1', existing: true, slug: 'pr-36' });

    expect(result.branch).toBe('ada-patch-1');
    expect(result.baseBranch).toBe('origin/ada-patch-1');
    expect(run(result.worktreePath, ['rev-parse', 'HEAD'])).toBe(run(web, ['rev-parse', 'HEAD']));
    expect(run(result.worktreePath, ['rev-parse', '--abbrev-ref', '@{upstream}'])).toBe('origin/ada-patch-1');
  });

  test('a local copy nothing has checked out is brought level when only behind origin, and left alone when it went its own way', async () => {
    const repo = join(root, 'repo');
    const web = join(root, 'web');
    const run = (cwd: string, args: string[]) =>
      execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    run(repo, ['branch', 'ada-behind', 'origin/ada-patch-1']);
    run(web, ['switch', '-q', '-c', 'ada-behind']);
    writeFileSync(join(web, 'NOTES.md'), 'pushed from elsewhere\n');
    run(web, ['add', '.']);
    run(web, ['commit', '-qm', 'Pushed from elsewhere']);
    run(web, ['push', '-q', 'origin', 'ada-behind']);
    run(repo, ['fetch', '-q', 'origin']);
    const level = await setupWorktree({ repoPath: repo, branch: 'ada-behind', existing: true, slug: 'behind' });
    expect(run(level.worktreePath, ['rev-parse', 'HEAD'])).toBe(run(web, ['rev-parse', 'HEAD']));

    run(repo, ['branch', 'ada-apart', 'origin/ada-patch-1']);
    run(repo, ['branch', '-q', '--set-upstream-to=origin/ada-patch-1', 'ada-apart']);
    const local = run(repo, ['commit-tree', '-p', 'ada-apart', '-m', 'Local only', `${run(repo, ['rev-parse', 'ada-apart'])}^{tree}`]);
    run(repo, ['branch', '-f', 'ada-apart', local]);
    run(web, ['switch', '-q', '-c', 'ada-apart', 'origin/ada-patch-1']);
    writeFileSync(join(web, 'OTHER.md'), 'theirs\n');
    run(web, ['add', '.']);
    run(web, ['commit', '-qm', 'Theirs']);
    run(web, ['push', '-q', 'origin', 'ada-apart']);
    run(repo, ['fetch', '-q', 'origin']);
    await expect(setupWorktree({ repoPath: repo, branch: 'ada-apart', existing: true, slug: 'apart' })).rejects.toThrow(/left as it is/);
    expect(run(repo, ['rev-parse', 'ada-apart']), 'the local commit is untouched').toBe(local);
  });

  test("without existing, a name a teammate's origin branch already uses still starts the operator's own new branch", async () => {
    const result = await setupWorktree({ repoPath: join(root, 'repo'), branch: 'ada-patch-1', slug: 'mine' });
    expect(result.branch).toBe('test/ada-patch-1');
  });

  test('a branch already checked out is handed back while clean and level with origin, and left alone once it isn’t', async () => {
    const repo = join(root, 'repo');
    const checkout = join(root, 'repo-pr-36');
    const run = (args: string[]) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const again = await setupWorktree({ repoPath: repo, branch: 'ada-patch-1', existing: true, slug: 'pr-36-again' });
    expect(realpathSync(again.worktreePath)).toBe(realpathSync(checkout));
    expect(again.reused).toBe(true);
    expect(existsSync(join(root, 'repo-pr-36-again')), 'no second checkout').toBe(false);
    writeFileSync(join(checkout, 'README.md'), '# Mid-edit\n');
    await expect(setupWorktree({ repoPath: repo, branch: 'ada-patch-1', existing: true })).rejects.toThrow(/with uncommitted changes/);
    run(['commit', '-qam', 'Local work']);
    await expect(setupWorktree({ repoPath: repo, branch: 'ada-patch-1', existing: true })).rejects.toThrow(/not level with origin/);
  });

  test('an extra install path outside the worktree is refused before anything is made', async () => {
    const repo = join(root, 'repo');
    await expect(
      setupWorktree({ repoPath: repo, branch: 'test/escape', slug: 'escape', extraInstalls: ['../outside'] })
    ).rejects.toThrow(/relative paths without/);
    expect(existsSync(join(root, 'repo-escape'))).toBe(false);
    expect(execFileSync('git', ['branch', '--list', 'test/escape'], { cwd: repo, encoding: 'utf8' })).toBe('');
  });

  // The hung package manager is a shell script, which Windows can't run.
  test.skipIf(process.platform === 'win32')(
    'a cancelled call stops a hung install at once instead of blocking the server',
    async () => {
      const repo = join(root, 'hung');
      const bin = join(root, 'bin');
      const run = (args: string[]) =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      mkdirSync(repo);
      mkdirSync(bin);
      writeFileSync(join(bin, 'hangpm'), '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
      run(['init', '-q', '-b', 'main']);
      run(['config', 'user.email', 'ada@example.com']);
      run(['config', 'user.name', 'Ada']);
      writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'hung', packageManager: 'hangpm@1.0.0' }));
      run(['add', '.']);
      run(['commit', '-m', 'initial']);

      const path = process.env.PATH;
      process.env.PATH = `${bin}:${path}`;
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 300);
      const started = Date.now();
      const result = await setupWorktree({
        repoPath: repo,
        branch: 'test/hung',
        slug: 'hung',
        signal: controller.signal
      }).finally(() => {
        process.env.PATH = path;
      });

      expect(Date.now() - started).toBeLessThan(5_000);
      expect(result.steps).toContainEqual(
        expect.objectContaining({ step: 'hangpm install', ok: false, output: expect.stringContaining('cancelled') })
      );
    }
  );
});

describe('removeWorktree', () => {
  let root: string;
  let repo: string;

  const run = (cwd: string, args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  const branchWith = (name: string) => {
    const path = join(root, `repo-${name}`);
    run(repo, ['worktree', 'add', path, '-b', name]);
    writeFileSync(join(path, `${name}.txt`), `${name}\n`);
    run(path, ['add', '.']);
    run(path, ['commit', '-m', name]);
    return path;
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'agentlayer-worktree-remove-'));
    const origin = join(root, 'origin.git');
    execFileSync('git', ['init', '--bare', origin], { encoding: 'utf8' });
    repo = join(root, 'repo');
    execFileSync('git', ['init', '-b', 'main', repo], { encoding: 'utf8' });
    run(repo, ['config', 'user.email', 'test@example.com']);
    run(repo, ['config', 'user.name', 'Test']);
    run(repo, ['config', 'commit.gpgsign', 'false']);
    writeFileSync(join(repo, 'README.md'), 'hello\n');
    run(repo, ['add', '.']);
    run(repo, ['commit', '-m', 'initial']);
    run(repo, ['remote', 'add', 'origin', origin]);
    run(repo, ['push', '-u', 'origin', 'main']);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test('a branch fast-forwarded into local main goes without force, though main is unpushed', async () => {
    const path = branchWith('landed');
    run(repo, ['merge', '--ff-only', 'landed']);
    expect(await removeWorktree({ worktreePath: path, dryRun: true })).toMatchObject({
      status: 'removable',
      unpushed: 0
    });
    const result = await removeWorktree({ worktreePath: path, deleteBranch: true });
    expect(result).toMatchObject({ status: 'removed', branchDeleted: true });
    expect(existsSync(path)).toBe(false);
    expect(run(repo, ['branch', '--list', 'landed'])).toBe('');
  });

  test('a commit on no remote and no local base branch still needs force', async () => {
    const path = branchWith('stranded');
    expect(await removeWorktree({ worktreePath: path, deleteBranch: true })).toMatchObject({
      status: 'blocked-unpushed',
      unpushed: 1
    });
    expect(existsSync(path)).toBe(true);
  });
});
