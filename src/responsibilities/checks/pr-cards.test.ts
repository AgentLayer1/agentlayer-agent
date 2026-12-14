import { describe, expect, test } from 'bun:test';
import type { Owed, Sweep, SweepPr } from '@/github/sweep';
import { checkPrReplies, checkPrReviews, type PrReads } from './pr-cards';
import { settles } from './run';

const owedAt = (at: string): Owed => ({
  id: at,
  url: 'https://github.com/acme/web/pull/1#c',
  who: 'ace',
  kind: 'person',
  at,
  where: 'inline',
  body: 'Why this?',
  new: true
});

const pr = (number: number, fields: Partial<SweepPr> = {}): SweepPr => ({
  number,
  title: `Change ${number}`,
  url: `https://github.com/acme/web/pull/${number}`,
  author: 'ace',
  mine: false,
  draft: false,
  mergeable: 'MERGEABLE',
  reviewDecision: null,
  head: `ace/change-${number}`,
  headOid: `abcdef${number}0000`,
  base: 'main',
  issues: [],
  review: 'none',
  owed: [],
  drafted: 0,
  failingChecks: [],
  ...fields
});

const sweepOf = (repo: string, prs: readonly SweepPr[]): Sweep => ({
  login: 'ada',
  repo,
  fetchedAt: '2026-12-14T10:00:00Z',
  since: null,
  prs: [...prs],
  issues: [],
  truncated: [],
  checksNote: ''
});

const PRS: Record<string, readonly SweepPr[]> = {
  'acme/web': [
    pr(12, { review: 'owed' }),
    pr(13, { review: 're-review' }),
    pr(14, { review: 'pending' }),
    pr(15, { review: 'owed', draft: true }),
    pr(16, { owed: [owedAt('2026-12-14T09:00:00Z')] }),
    pr(17),
    pr(20, { mine: true, author: 'ada', owed: [owedAt('2026-12-14T08:00:00Z'), owedAt('2026-12-14T09:30:00Z')] }),
    pr(21, { mine: true, author: 'ada' }),
    pr(22, { mine: true, author: 'ada', draft: true, owed: [owedAt('2026-12-14T09:00:00Z')] })
  ],
  'acme/api': [pr(7, { review: 'owed' })]
};

const readsOf = (overrides: Partial<PrReads> = {}): PrReads => ({
  login: () => 'ada',
  repos: async () => Object.keys(PRS),
  sweep: async (repo) => sweepOf(repo, PRS[repo] ?? []),
  ...overrides
});

describe('the PR review check', () => {
  test('posts a card for each teammate pull request waiting on the review, and none for a draft or a pending review', async () => {
    const found = await checkPrReviews(readsOf());
    expect(found.post.map(({ source }) => source)).toEqual([
      'review:acme/web#12@abcdef1:',
      'review:acme/web#13@abcdef1:',
      'review:acme/web#16@abcdef1:2026-12-14T09:00:00Z',
      'review:acme/api#7@abcdef7:'
    ]);
    expect(found.note).toBe('4 pull requests to review: #12, #13, #16, #7');
    expect(found.post[0]?.prompt).toBe('/agentlayer:engineer review 12 --repo acme/web --draft');
    expect(found.post.map(({ trigger }) => trigger)).toEqual([
      'not reviewed yet · by ace',
      'pushed since your review · by ace',
      'ace answered you · by ace',
      'not reviewed yet · by ace'
    ]);
  });

  test('a push names a new head, so it raises a fresh card after the last one was started', async () => {
    const pushed = readsOf({
      sweep: async (repo) =>
        sweepOf(repo, repo === 'acme/web' ? [pr(12, { review: 're-review', headOid: '9999999abc' })] : [])
    });
    expect((await checkPrReviews(pushed)).post.map(({ source }) => source)).toEqual(['review:acme/web#12@9999999:']);
  });

  test('a repo GitHub did not answer keeps its cards waiting; the others settle', async () => {
    const found = await checkPrReviews(
      readsOf({
        sweep: async (repo) =>
          repo === 'acme/api' ? Promise.reject(new Error('HTTP 502')) : sweepOf(repo, PRS[repo] ?? [])
      })
    );
    expect(found.looked).toBe(true);
    expect(settles(found, 'review:acme/api#7@abcdef7:'), 'the unread repo keeps its card').toBe(false);
    expect(settles(found, 'review:acme/web#99@abcdef9:'), 'a read repo retires what it no longer posts').toBe(true);
  });

  test('without GitHub, a login or a repo it says so and settles nothing', async () => {
    expect(await checkPrReviews(readsOf({ sweep: () => Promise.reject(new Error('401')) }))).toMatchObject({
      looked: false,
      post: []
    });
    expect(await checkPrReviews(readsOf({ login: () => '' }))).toMatchObject({ looked: false });
    expect(await checkPrReviews(readsOf({ repos: async () => [] }))).toMatchObject({ looked: false });
  });
});

describe('the PR replies check', () => {
  test("posts a card for each of the operator's pull requests with comments waiting, keyed by the newest one", async () => {
    const found = await checkPrReplies(readsOf());
    expect(found.post.map(({ source }) => source)).toEqual(['replies:acme/web#20@2026-12-14T09:30:00Z']);
    expect(found.post[0]).toMatchObject({
      prompt: '/agentlayer:engineer replies 20 --repo acme/web --commit --draft',
      trigger: '2 threads waiting on you'
    });
    expect(found.note).toBe('1 pull request of yours with comments to answer: #20');
  });

  test('asks the sweep for teammate pull requests only when reviewing', async () => {
    const asked: boolean[] = [];
    const reads = readsOf({
      sweep: async (repo, _login, everyTeammate) => (asked.push(everyTeammate), sweepOf(repo, []))
    });
    await checkPrReplies(reads);
    await checkPrReviews(reads);
    expect(asked).toEqual([false, false, true, true]);
  });
});
