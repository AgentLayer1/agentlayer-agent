import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { REVIEW_DRAFT_OPERATIONS, draftReview } from './review-draft';

// A stand-in gh on PATH answers each GraphQL operation by name and logs every call, one per block.
describe('github_review_draft', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'gh-review-'));
  const log = join(scratch, 'calls.log');
  const pending = join(scratch, 'pending.json');
  const failing = join(scratch, 'fail-on');
  const preloadPath = process.env.PATH;

  interface Drafted {
    id: string;
    login: string;
    comments?: { path: string; line: number; body: string }[];
    answers?: string[];
    /** Threads where a reviewer spoke after the viewer's pending reply. */
    reopened?: string[];
    /** The head the pending review was started at; the PR's head when unset. */
    at?: string;
    /** Its summary; one begun without a summary has an empty body. */
    body?: string;
  }
  const pendingAnswer = (reviews: Drafted[]): string =>
    JSON.stringify({
      data: {
        viewer: { login: 'jane-doe' },
        repository: {
          pullRequest: {
            id: 'PR_1',
            url: 'https://github.com/acme/app/pull/12',
            headRefOid: 'b2c3d4e5f6',
            reviews: {
              nodes: reviews.map(({ id, login, comments = [], at = 'b2c3d4e5f6', body = 'Earlier text.' }) => ({
                id,
                author: { login },
                body,
                commit: { oid: at },
                comments: { nodes: comments }
              }))
            },
            reviewThreads: {
              nodes: reviews.flatMap(({ login, answers = [], reopened = [] }) => [
                ...answers.map((id) => ({ id, comments: { nodes: [{ author: { login }, pullRequestReview: { state: 'PENDING' } }] } })),
                ...reopened.map((id) => ({ id, comments: { nodes: [{ author: { login: 'octo-bot' }, pullRequestReview: { state: 'COMMENTED' } }] } }))
              ])
            }
          }
        }
      }
    });

  beforeAll(() => {
    mkdirSync(join(scratch, 'bin'));
    writeFileSync(
      join(scratch, 'bin', 'gh'),
      [
        '#!/bin/sh',
        `printf '%s\\n<<END>>\\n' "$*" >> '${log}'`,
        `fail=$(cat '${failing}')`,
        'case "$*" in *"$fail"*) [ -n "$fail" ] && { echo "GraphQL: thread not found" >&2; exit 1; } ;; esac',
        'case "$*" in',
        `  *PendingReview*) cat '${pending}' ;;`,
        `  *addPullRequestReviewThreadReply*) echo '{"data":{"addPullRequestReviewThreadReply":{"comment":{"id":"C_1","url":"u"}}}}' ;;`,
        `  *addPullRequestReviewThread*) echo '{"data":{"addPullRequestReviewThread":{"thread":{"id":"T_1"}}}}' ;;`,
        `  *addPullRequestReview*) echo '{"data":{"addPullRequestReview":{"pullRequestReview":{"id":"R_new"}}}}' ;;`,
        `  *updatePullRequestReview*) echo '{"data":{"updatePullRequestReview":{"pullRequestReview":{"id":"R_mine"}}}}' ;;`,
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
    writeFileSync(failing, '');
    writeFileSync(pending, pendingAnswer([]));
  });

  const calls = (): string[] =>
    readFileSync(log, 'utf-8')
      .split('<<END>>\n')
      .filter((call) => call.trim() !== '');
  const started = (): boolean => calls().some((call) => /addPullRequestReview\(/.test(call));

  const comment = { path: 'src/app.ts', line: 40, body: 'This drops the error.' };
  const reply = { threadId: 'PRRT_9', body: 'Fixed in the next commit.' };

  test('starts a pending review when there is none, then adds the comment and the reply to it', async () => {
    const result = await draftReview({ repo: 'acme/app', number: 12, comments: [comment], replies: [reply] });
    expect(result).toMatchObject({ ok: true, review: 'R_new', started: true, comments: 1, replies: 1 });
    expect(started()).toBe(true);
    const [, , thread, answer] = calls();
    expect(thread).toContain('pullRequestReviewId=R_new');
    expect(thread).toContain('side=RIGHT');
    expect(thread).not.toContain('startLine=');
    expect(answer).toContain('threadId=PRRT_9');
  });

  test("adds to the viewer's own pending review, and a summary replaces its text", async () => {
    writeFileSync(pending, pendingAnswer([{ id: 'R_mine', login: 'Jane-Doe' }]));
    const result = await draftReview({ repo: 'acme/app', number: 12, summary: 'Two things.', replies: [reply] });
    expect(result).toMatchObject({ review: 'R_mine', started: false });
    expect(started()).toBe(false);
    expect(calls().some((call) => call.includes('updatePullRequestReview') && call.includes('body=Two things.'))).toBe(true);
    expect(result.summaryToPaste).toBe('Two things.');
  });

  test('a saved summary comes back to paste, since the review box can open without it', async () => {
    const saved = await draftReview({ repo: 'acme/app', number: 12, summary: 'Two things.' });
    expect(saved).toMatchObject({ started: true, summaryToPaste: 'Two things.' });
    expect(saved.note).toContain('summaryToPaste');
    const repliesOnly = await draftReview({ repo: 'acme/app', number: 12, replies: [reply] });
    expect(repliesOnly).not.toHaveProperty('summaryToPaste');
    expect(repliesOnly.note).not.toContain('summaryToPaste');
  });

  test('a summary for a pending review begun without one is handed back, and the replies still go in', async () => {
    writeFileSync(pending, pendingAnswer([{ id: 'R_mine', login: 'jane-doe', body: '' }]));
    const result = await draftReview({ repo: 'acme/app', number: 12, summary: 'Two things.', replies: [reply] });
    expect(result).toMatchObject({ review: 'R_mine', replies: 1 });
    expect(result.skipped[0]).toStartWith('summary: GitHub edits no pending review begun without one');
    expect(result.summaryToPaste).toBe('Two things.');
    expect(calls().some((call) => call.includes('updatePullRequestReview'))).toBe(false);
  });

  test("another reviewer's pending review is never written to", async () => {
    writeFileSync(pending, pendingAnswer([{ id: 'R_theirs', login: 'octo-bot' }]));
    await draftReview({ repo: 'acme/app', number: 12, comments: [comment] });
    expect(calls().some((call) => call.includes('R_theirs'))).toBe(false);
    expect(started()).toBe(true);
  });

  test('a thread already answered in the pending review, or a comment already in it, is not drafted again', async () => {
    writeFileSync(pending, pendingAnswer([{ id: 'R_mine', login: 'jane-doe', comments: [comment], answers: ['PRRT_9'] }]));
    const result = await draftReview({ repo: 'acme/app', number: 12, comments: [comment], replies: [reply] });
    expect(result).toMatchObject({ review: 'R_mine', comments: 0, replies: 0 });
    expect(result.skipped).toHaveLength(2);
    expect(calls().filter((call) => call.includes('mutation'))).toEqual([]);
  });

  test('a pending review begun at an older head is refused before anything is added to it', async () => {
    writeFileSync(pending, pendingAnswer([{ id: 'R_mine', login: 'jane-doe', at: 'a1b2c3d4e5' }]));
    await expect(draftReview({ repo: 'acme/app', number: 12, comments: [comment] })).rejects.toThrow(
      'was started at a1b2c3d, before the PR\'s head b2c3d4e: submit or discard it on GitHub first'
    );
    expect(calls().filter((call) => call.includes('mutation'))).toEqual([]);
  });

  test('a reviewer speaking after my pending reply makes the thread owed again, so a new reply goes in', async () => {
    writeFileSync(pending, pendingAnswer([{ id: 'R_mine', login: 'jane-doe', reopened: ['PRRT_9'] }]));
    const result = await draftReview({ repo: 'acme/app', number: 12, replies: [reply] });
    expect(result).toMatchObject({ replies: 1, skipped: [] });
  });

  test('a failure says how many went in before it', async () => {
    writeFileSync(failing, 'PRRT_bad');
    const run = draftReview({ repo: 'acme/app', number: 12, comments: [comment], replies: [{ threadId: 'PRRT_bad', body: 'x' }] });
    await expect(run).rejects.toThrow(/thread PRRT_bad failed after 1 of 2 .*nothing is visible to anyone else/);
  });

  test('an empty draft is refused before GitHub is called', async () => {
    await expect(draftReview({ repo: 'acme/app', number: 12 })).rejects.toThrow(/Nothing to draft/);
    expect(calls()).toEqual([]);
  });

  test('sends only its own operations, and nothing that submits or deletes a review', async () => {
    await draftReview({ repo: 'acme/app', number: 12, summary: 'S', comments: [{ ...comment, startLine: 38 }], replies: [reply] });
    calls().forEach((call) => {
      expect(REVIEW_DRAFT_OPERATIONS.some((operation) => call.includes(operation))).toBe(true);
    });
    const source = readFileSync(join(import.meta.dir, 'review-draft.ts'), 'utf-8');
    expect(source).not.toMatch(/submitPullRequestReview|deletePullRequestReview|dismissPullRequestReview|\bevent\s*:/);
  });
});
