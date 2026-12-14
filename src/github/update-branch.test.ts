import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { z } from 'zod';
import { tools as reads } from './reads';
import { refusalOf, tools, type BranchState } from './update-branch';

const HEAD = 'a'.repeat(40);
const MOVED = 'b'.repeat(40);

const OPEN: BranchState = {
  author: 'ada',
  state: 'OPEN',
  headRefName: 'ada/export',
  headRefOid: HEAD,
  baseRefName: 'main',
  isCrossRepository: false,
  mergeable: 'MERGEABLE'
};

// The PR as `gh pr view --json` prints it: the author as an object.
const asGh = (state: BranchState): string => JSON.stringify({ ...state, author: { login: state.author } });

describe('refusalOf', () => {
  test('an open, same-repository PR at the previewed head that is behind may be updated', () => {
    expect(refusalOf(OPEN, HEAD, 3, 'Ada')).toBeNull();
  });

  test('says why it would not, one reason each', () => {
    expect(refusalOf({ ...OPEN, state: 'MERGED' }, HEAD, 3, 'ada')).toBe('It is merged, not open.');
    expect(refusalOf({ ...OPEN, author: 'ace' }, HEAD, 3, 'ada')).toContain('only your own pull requests');
    expect(refusalOf({ ...OPEN, isCrossRepository: true }, HEAD, 3, 'ada')).toContain('fork');
    expect(refusalOf({ ...OPEN, headRefOid: MOVED }, HEAD, 3, 'ada')).toBe(
      'Its head moved to bbbbbbb since the preview showed aaaaaaa; look again first.'
    );
    expect(refusalOf({ ...OPEN, mergeable: 'CONFLICTING' }, HEAD, 3, 'ada')).toContain('conflicts with main');
    expect(refusalOf(OPEN, HEAD, 0, 'ada')).toBe('It already has everything on main.');
  });
});

// A stand-in gh on PATH: the PR from a file, behind counts in turn (before, after), the PUT logged and its exit chosen.
describe('github_pr_update_branch', () => {
  const update = tools.find((tool) => tool.name === 'github_pr_update_branch');
  const scratch = mkdtempSync(join(tmpdir(), 'gh-update-branch-'));
  const log = join(scratch, 'calls.log');
  const pr = join(scratch, 'pr.json');
  const behind = join(scratch, 'behind');
  const putFails = join(scratch, 'put-fails');
  const preloadPath = process.env.PATH;

  beforeAll(() => {
    mkdirSync(join(scratch, 'bin'));
    writeFileSync(
      join(scratch, 'bin', 'gh'),
      [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> '${log}'`,
        'case "$1 $2 $3" in',
        `  "pr view"*) cat '${pr}' ;;`,
        `  "api user"*) echo ada ;;`,
        `  "api -X PUT") if [ -s '${putFails}' ]; then cat '${putFails}' >&2; exit 1; fi; echo '{"message":"Updating pull request branch."}' ;;`,
        `  api*) head -n 1 '${behind}'; tail -n +2 '${behind}' > '${behind}.next'; mv '${behind}.next' '${behind}' ;;`,
        'esac',
        ''
      ].join('\n'),
      { mode: 0o755 }
    );
    process.env.PATH = [join(scratch, 'bin'), preloadPath].join(delimiter);
  });
  afterAll(() => {
    process.env.PATH = preloadPath;
    rmSync(scratch, { recursive: true, force: true });
  });
  beforeEach(() => {
    writeFileSync(log, '');
    writeFileSync(putFails, '');
    writeFileSync(pr, asGh(OPEN));
  });

  const call = (expected = HEAD) => {
    if (!update) {
      throw new Error('github_pr_update_branch is not registered');
    }
    return update.handler(
      z.object(update.inputSchema).parse({ repo: 'acme/app', number: 42, expected_head_sha: expected })
    );
  };
  const put = () =>
    readFileSync(log, 'utf-8')
      .split('\n')
      .filter((line) => line.includes('update-branch'));

  test("runs without asking, and a teammate's PR sends nothing", async () => {
    expect(update?.askOnly).toBeUndefined();
    writeFileSync(behind, '3\n');
    writeFileSync(pr, asGh({ ...OPEN, author: 'ace' }));
    await expect(call()).resolves.toMatchObject({ ok: false, outcome: 'refused' });
    expect(put()).toEqual([]);
  });

  test('sends the previewed head with the update, and reads updated once the base is in', async () => {
    writeFileSync(behind, '3\n0\n');
    await expect(call()).resolves.toMatchObject({ outcome: 'updated', line: 'Updated with main.' });
    expect(put()).toEqual([`api -X PUT repos/acme/app/pulls/42/update-branch -f expected_head_sha=${HEAD}`]);
  });

  test('reads pending while GitHub is still merging, after one look', async () => {
    writeFileSync(behind, '3\n3\n');
    await expect(call()).resolves.toMatchObject({ outcome: 'pending' });
    expect(
      readFileSync(log, 'utf-8')
        .split('\n')
        .filter((line) => line.includes('/compare/'))
    ).toHaveLength(2);
  });

  test('a head that moved since the preview sends nothing', async () => {
    writeFileSync(behind, '3\n');
    writeFileSync(pr, asGh({ ...OPEN, headRefOid: MOVED }));
    await expect(call()).resolves.toMatchObject({ ok: false, outcome: 'refused' });
    expect(put()).toEqual([]);
  });

  test("GitHub's own refusal comes back as the line, not a thrown error", async () => {
    writeFileSync(behind, '3\n');
    writeFileSync(putFails, 'HTTP 422: merge conflict between base and head\n');
    const result = await call();
    expect(result).toMatchObject({ ok: false, outcome: 'refused' });
    expect(JSON.stringify(result)).toContain('merge conflict');
  });

  test("github_pr_view says how far an open PR's branch is behind its base, so the preview can offer it", async () => {
    writeFileSync(behind, '3\n');
    const view = reads.find((tool) => tool.name === 'github_pr_view');
    if (!view) {
      throw new Error('github_pr_view is not registered');
    }
    const shown = await view.handler(
      z.object(view.inputSchema).parse({ repo: 'acme/app', number: 42, behind_by: true })
    );
    expect(String(shown)).toContain('"behindBy": 3');
  });
});
