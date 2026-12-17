import { describe, expect, test } from 'bun:test';
import type { Owed, Sweep, SweepPr } from '@/github/sweep';
import { EMPTY_LEDGER } from '@/proposals/ledger';
import { decide, settleLane } from '@/proposals/rules';
import { checkCi, checkPrReplies, checkPrReviews, type PrReads } from './pr-cards';
import { settles, type CheckResult } from './run';
import type { SavedReview } from './saved-reviews';

const owedAt = (at: string, who = 'ace'): Owed => ({
  id: at,
  url: 'https://github.com/acme/web/pull/1#c',
  who,
  kind: 'person',
  at,
  where: 'inline',
  body: 'Why this?',
  new: true
});

const pr = (number: number, { headOid = `abcdef${number}0000`, ...fields }: Partial<SweepPr> = {}): SweepPr => ({
  number,
  title: `Change ${number}`,
  url: `https://github.com/acme/web/pull/${number}`,
  author: 'ace',
  mine: false,
  draft: false,
  mergeable: 'MERGEABLE',
  reviewDecision: null,
  head: `ace/change-${number}`,
  headOid,
  workHeads: [headOid],
  base: 'main',
  issues: [],
  review: 'none',
  requestedAt: '',
  staleDraftAt: '',
  owed: [],
  spokeAt: '',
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
    pr(16, { owed: [owedAt('2026-12-14T09:00:00Z', 'lee')] }),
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
  ended: async () => [],
  saved: () => [],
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
    expect(found.note).toBe('4 teammate pull requests waiting on you: #12, #13, #16, #7');
    expect(found.post[0]?.prompt).toBe('/agentlayer:engineer review 12 --repo acme/web --draft');
    expect(found.post.map(({ trigger }) => trigger)).toEqual([
      'not reviewed yet · by ace',
      'pushed since your review · by ace',
      'lee wrote to you',
      'not reviewed yet · by ace'
    ]);
  });

  test('a card started stays quiet while its pull request is unchanged, and a push raises a fresh one', async () => {
    const at = (headOid: string) =>
      readsOf({ repos: async () => ['acme/web'], sweep: async (repo) => sweepOf(repo, [pr(12, { review: 're-review', headOid })]) });
    const settle = (ledger: typeof EMPTY_LEDGER, found: CheckResult) =>
      settleLane(ledger, 'pr-reviews', ({ source }) => settles(found, source), found.post, new Date('2026-12-14T10:00:00Z'));
    const first = settle(EMPTY_LEDGER, await checkPrReviews(at('abcdef1000')));
    const id = first.proposals[0]?.id ?? '';
    const started = decide(first, id, 'start', new Date('2026-12-14T10:05:00Z'));
    if (started.outcome !== 'decided') {
      throw new Error('the card should start');
    }
    const waiting = (ledger: typeof EMPTY_LEDGER) => ledger.proposals.filter(({ state }) => state === 'waiting').map(({ source }) => source);
    expect(waiting(settle(started.ledger, await checkPrReviews(at('abcdef1000')))), 'unchanged, it stays started').toEqual([]);
    expect(waiting(settle(started.ledger, await checkPrReviews(at('9999999abc'))))).toEqual(['review:acme/web#12@9999999:']);
  });

  test('only what a teammate said since the operator last spoke raises a card, and a review owed is keyed by its push', async () => {
    const reviewed = (spokeAt: string, fields: Partial<SweepPr> = {}) =>
      readsOf({
        repos: async () => ['acme/web'],
        sweep: async (repo) =>
          sweepOf(repo, [pr(16, { owed: [owedAt('2026-11-16T15:30:00Z'), owedAt('2026-11-26T13:00:00Z')], spokeAt, ...fields })])
      });
    const sources = async (reads: PrReads) => (await checkPrReviews(reads)).post.map(({ source }) => source);

    expect(await sources(reviewed('2026-11-30T14:00:00Z')), 'approved after both comments').toEqual([]);
    expect(await sources(reviewed('2026-11-20T09:00:00Z')), 'one comment came after').toEqual([
      'review:acme/web#16@abcdef1:2026-11-26T13:00:00Z'
    ]);
    expect(await sources(reviewed('', { review: 're-review' })), 'a push owes the review, whatever the threads say').toEqual([
      'review:acme/web#16@abcdef1:'
    ]);
  });

  const cardsFor = async (fields: Partial<SweepPr>, saved: readonly SavedReview[] = []) =>
    (await checkPrReviews(readsOf({ repos: async () => ['acme/web'], sweep: async (repo) => sweepOf(repo, [pr(16, fields)]), saved: () => saved }))).post;

  test('new code after an approval gets the short card, and a message the answer card; only a review owed gets the full one', async () => {
    const kind = async (fields: Partial<SweepPr>) => (await cardsFor(fields)).map(({ prompt, estimate, title }) => [prompt, estimate, title]);
    const command = '/agentlayer:engineer review 16 --repo acme/web';
    expect(await kind({ review: 'catch-up' })).toEqual([
      [`${command} --catch-up --draft`, '15m', 'New code on #16 since you approved: Change 16']
    ]);
    expect(await kind({ owed: [owedAt('2026-12-14T09:00:00Z', 'lee')] })).toEqual([
      [`${command} --catch-up --draft`, '10m', 'Answer lee on #16: Change 16']
    ]);
    const askedAgain: Partial<SweepPr> = { review: 're-review', requestedAt: '2026-12-14T09:00:00Z' };
    expect(await kind(askedAgain), 'asked again, the author wants a review').toEqual([
      [`${command} --draft`, '45m', 'Review #16: Change 16']
    ]);
    const [full] = await cardsFor(askedAgain);
    const [short] = await cardsFor({ review: 'catch-up' });
    expect(full?.trigger).toBe('asked for your review again · by ace');
    expect(full?.source, 'starting the short card never holds back the full one').not.toBe(short?.source);
  });

  describe('when the home already wrote a review', () => {
    const review: SavedReview = { mode: 'review', pr: 16, head: 'abcdef19', at: '2026-12-14T14:37:00+08:00', clean: false };
    const owes: Partial<SweepPr> = { review: 're-review', headOid: 'fffffff000', workHeads: ['abcdef1999', 'fffffff000'] };
    const sources = async (fields: Partial<SweepPr>, saved: readonly SavedReview[] = [review]) =>
      (await cardsFor(fields, saved)).map(({ source }) => source.split('@')[1]);

    test('of this work, the card only sends it, the base merged in since or not', async () => {
      expect(await cardsFor(owes, [review])).toMatchObject([
        { title: 'Put your review of #16 on GitHub: Change 16', estimate: '5m', prompt: expect.stringContaining('--catch-up --draft') }
      ]);
      const spokeSince = { ...owes, spokeAt: '2026-12-14T08:00:00Z' };
      expect(await sources({ ...spokeSince, review: 'none' }), 'sent since').toEqual([]);
      expect(await sources(spokeSince), 'answered in a comment since').toEqual([]);
      expect(await sources({ ...spokeSince, review: 'owed' }), 'a comment is no first review').toEqual(['abcdef1:unsent']);
      const approvedBefore = { ...owes, review: 'none' as const, spokeAt: '2026-12-14T06:00:00Z' };
      expect(await sources(approvedBefore), 'found after approving this very commit').toEqual(['abcdef1:unsent']);
    });

    test('of other work, or before the author asked again, it counts for nothing', async () => {
      expect(await sources(owes, [{ ...review, pr: 17 }])).toEqual(['abcdef1:']);
      expect(await sources({ ...owes, workHeads: ['9999999000'] })).toEqual(['9999999:']);
      const clean = [{ ...review, clean: true }];
      const [again] = await cardsFor({ ...owes, requestedAt: '2026-12-14T08:00:00Z' }, clean);
      expect(again).toMatchObject({ estimate: '45m', trigger: 'asked for your review again · by ace', newsAt: '2026-12-14T08:00:00Z' });
      expect(await sources({ ...owes, requestedAt: '2026-12-14T06:00:00Z' }), 'written since they asked').toEqual(['abcdef1:unsent']);
    });

    test('a dismissed card comes back for a message, a request or a review finished since, and nothing else', async () => {
      const newsAt = async (fields: Partial<SweepPr>, saved: readonly SavedReview[] = []) => (await cardsFor(fields, saved))[0]?.newsAt;
      expect(await newsAt({ ...owes })).toBe('');
      expect(await newsAt({ ...owes, owed: [owedAt('2026-12-14T09:00:00Z')] })).toBe('2026-12-14T09:00:00Z');
      expect(await newsAt({ ...owes, owed: [owedAt('2026-12-14T05:00:00Z')] }, [review]), 'by instant, not by text').toBe(review.at);
    });

    test('that found nothing on a PR they approved, only a message since raises a card', async () => {
      const approved: Partial<SweepPr> = { ...owes, review: 'catch-up' };
      const clean = [review, { ...review, at: '2026-12-14T15:00:00+08:00', clean: true }];
      expect(await sources(approved), 'it found something').toEqual(['abcdef1:unsent']);
      expect(await sources(approved, clean), 'the newest one speaks').toEqual([]);
      expect(await sources({ ...approved, owed: [owedAt('2026-12-14T06:00:00Z')] }, clean), 'said before it').toEqual([]);
      expect(await sources({ ...approved, owed: [owedAt('2026-12-14T08:00:00Z')] }, clean)).toEqual(['abcdef1:2026-12-14T08:00:00Z']);
      expect(await sources({ ...owes }, clean), 'an author still waiting on the review itself').toEqual(['abcdef1:unsent']);
    });
  });

  test('a repo GitHub did not answer keeps its cards waiting; the others settle', async () => {
    const found = await checkPrReviews(
      readsOf({
        sweep: async (repo) =>
          repo === 'acme/api' ? Promise.reject(new Error('HTTP 502')) : sweepOf(repo, PRS[repo] ?? [])
      })
    );
    expect(found.looked).toBe(true);
    expect(found.note).toBe("3 teammate pull requests waiting on you: #12, #13, #16; couldn't read acme/api");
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
      prompt: '/agentlayer:engineer replies 20 --repo acme/web --commit --draft --describe',
      trigger: '2 comments waiting on you'
    });
    expect(found.note).toBe('1 pull request of yours with comments to answer: #20');
  });

  test('replies the home already wrote for the newest comment get a card that only posts them', async () => {
    const mine: Partial<SweepPr> = { mine: true, author: 'ada', owed: [owedAt('2026-12-14T09:30:00Z')], spokeAt: '2026-12-14T08:00:00Z' };
    const reply: SavedReview = { mode: 'reply', pr: 20, head: 'abcdef2', at: '2026-12-14T10:00:00Z', clean: false };
    const cards = async (fields: Partial<SweepPr>, saved: readonly SavedReview[]) =>
      (
        await checkPrReplies(
          readsOf({ repos: async () => ['acme/web'], sweep: async (repo) => sweepOf(repo, [pr(20, { ...mine, ...fields })]), saved: () => saved })
        )
      ).post.map(({ source, estimate, prompt }) => [source.split('@')[1], estimate, prompt.split(' ').at(-1)]);
    expect(await cards({}, [reply])).toEqual([['2026-12-14T09:30:00Z:unsent', '5m', '--draft']]);
    expect(await cards({}, [{ ...reply, at: '2026-12-14T09:00:00Z' }]), 'written before the newest comment').toEqual([
      ['2026-12-14T09:30:00Z', '45m', '--describe']
    ]);
    expect(await cards({}, [{ ...reply, clean: true }]), 'nothing left to post').toEqual([['2026-12-14T09:30:00Z', '45m', '--describe']]);
    expect(await cards({}, [{ ...reply, mode: 'review' }]), "a review isn't a reply").toEqual([['2026-12-14T09:30:00Z', '45m', '--describe']]);
    expect(await cards({}, [{ ...reply, head: '1234567' }]), "another repo's #20, or an older head").toEqual([
      ['2026-12-14T09:30:00Z', '45m', '--describe']
    ]);
  });

  test('a card that drafts says when an unsent draft on an older head will block it', async () => {
    const [card] = (
      await checkPrReplies(
        readsOf({
          repos: async () => ['acme/web'],
          sweep: async (repo) =>
            sweepOf(repo, [pr(20, { mine: true, author: 'ada', owed: [owedAt('2026-12-14T09:30:00Z')], staleDraftAt: '2026-12-12T03:00:00Z' })])
        })
      )
    ).post;
    expect(card?.detail).toEndWith(' Your unsent pending review from 12-12 blocks the draft: submit or discard it at https://github.com/acme/web/pull/20/files first.');
  });

  test('answering the newest comment leaves no card for older ones the operator spoke after', async () => {
    const found = await checkPrReplies(
      readsOf({
        repos: async () => ['acme/web'],
        sweep: async (repo) =>
          sweepOf(repo, [pr(20, { mine: true, author: 'ada', owed: [owedAt('2026-12-14T08:00:00Z')], spokeAt: '2026-12-14T09:45:00Z' })])
      })
    );
    expect(found.post).toEqual([]);
  });

  test('each check reads only the pull requests it needs, and only CI reads their checks', async () => {
    const asked: string[] = [];
    const reads = readsOf({
      sweep: async (repo, _login, { mine, checks }) => (asked.push(`${mine ? 'mine' : 'theirs'}${checks ? '+checks' : ''}`), sweepOf(repo, []))
    });
    await checkPrReplies(reads);
    await checkPrReviews(reads);
    await checkCi(reads);
    expect(asked).toEqual(['mine', 'mine', 'theirs', 'theirs', 'mine+checks', 'mine+checks']);
  });
});

describe('the CI check', () => {
  const failing = [{ name: 'build', link: 'https://ci.example/1' }];
  const own = (number: number, fields: Partial<SweepPr> = {}) => pr(number, { mine: true, author: 'ada', ...fields });
  const ownPrs = (repo: string): readonly SweepPr[] =>
    repo === 'acme/web' ? [own(12, { failingChecks: failing }), own(13), own(14, { draft: true, failingChecks: failing })] : [own(7)];
  const ciReads = (overrides: Partial<PrReads> = {}) => readsOf({ sweep: async (repo) => sweepOf(repo, ownPrs(repo)), ...overrides });

  test("posts a card for each of the operator's pull requests that fails, keyed by its head, and none for a draft", async () => {
    const found = await checkCi(ciReads());
    expect(found.post.map(({ source }) => source)).toEqual(['ci:acme/web#12@abcdef1']);
    expect(found.post[0]).toMatchObject({ trigger: '1 failing: build', estimate: '30m' });
    expect(found.post[0]?.prompt).toContain('fix the failing CI on acme/web#12');
    expect(found.note).toBe('1 pull request of yours failing CI: #12');
  });

  test("checks GitHub wouldn't give are never read as passing: that repo's cards wait, the others settle", async () => {
    const found = await checkCi(
      ciReads({ sweep: async (repo) => sweepOf(repo, repo === 'acme/api' ? [own(7, { failingChecks: null })] : ownPrs(repo)) })
    );
    expect(settles(found, 'ci:acme/api#7@abcdef7'), 'the unread repo keeps its card').toBe(false);
    expect(settles(found, 'ci:acme/web#13@abcdef1'), 'a PR passing again in a repo it read').toBe(true);
    expect(found.note).toBe("1 pull request of yours failing CI: #12; couldn't read acme/api");
  });

  test('every read refused leaves every card waiting', async () => {
    const found = await checkCi(ciReads({ sweep: async (repo) => sweepOf(repo, [own(7, { failingChecks: null })]) }));
    expect(found).toMatchObject({ looked: false, post: [] });
  });
});
