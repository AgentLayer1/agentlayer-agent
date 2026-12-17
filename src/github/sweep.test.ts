import { describe, expect, test } from 'bun:test';
import { classify, type IssueNode, type PrNode, sinceOf, tally, withFailingChecks } from './sweep';

const ME = 'alice';
const user = (login: string) => ({ __typename: 'User', login });
const bot = (login: string) => ({ __typename: 'Bot', login });

let seq = 0;
const comment = (login: string, createdAt: string, body = 'a point', actor = user(login)) => ({
  author: actor,
  body,
  createdAt,
  url: `https://github.com/acme/app/pull/1#discussion_r${++seq}`
});

const thread = (comments: ReturnType<typeof comment>[], isResolved = false) => ({
  isResolved,
  isOutdated: false,
  path: 'src/a.ts',
  line: 10,
  authors: { nodes: comments.map(({ author }) => ({ author })) },
  last: { nodes: comments.slice(-1) }
});

const review = (login: string, state: string, submittedAt: string | null, body = '') => ({
  author: user(login),
  state,
  body,
  submittedAt,
  createdAt: submittedAt ?? '2026-10-01T00:00:00Z',
  url: `https://github.com/acme/app/pull/1#pullrequestreview-${++seq}`
});

const commit = (oid: string, committedDate: string, parents = 1) => ({ commit: { oid, committedDate, parents: { totalCount: parents } } });

const pr = (overrides: Partial<PrNode> = {}): PrNode => ({
  __typename: 'PullRequest',
  number: 1,
  title: 'A change',
  url: 'https://github.com/acme/app/pull/1',
  body: '',
  isDraft: false,
  mergeable: 'MERGEABLE',
  reviewDecision: 'REVIEW_REQUIRED',
  author: user(ME),
  headRefName: 'alice/change',
  headRefOid: 'ab12cd34ef56',
  baseRefName: 'main',
  closingIssuesReferences: { nodes: [] },
  reviewRequests: { nodes: [] },
  timelineItems: { nodes: [] },
  commits: { nodes: [commit('ab12cd34ef56', '2026-10-10T00:00:00Z')] },
  comments: { nodes: [] },
  reviews: { nodes: [] },
  reviewThreads: { nodes: [] },
  ...overrides
});

const issue = (overrides: Partial<IssueNode> = {}): IssueNode => ({
  __typename: 'Issue',
  number: 50,
  title: 'A bug',
  url: 'https://github.com/acme/app/issues/50',
  author: user('bob'),
  assignees: { nodes: [user(ME)] },
  comments: { nodes: [] },
  ...overrides
});

const run = (prs: PrNode[], issues: IssueNode[] = [], since: string | null = null) =>
  classify({ login: ME, repo: 'acme/app', since, fetchedAt: '2026-10-28T00:00:00Z', prs, issues });

describe('owed threads', () => {
  test('on my PR, an unresolved thread where someone else spoke last is owed', () => {
    const sweep = run([pr({ reviewThreads: { nodes: [thread([comment('bob', '2026-10-21T00:00:00Z')])] } })]);
    expect(sweep.prs[0]?.owed).toHaveLength(1);
    expect(sweep.prs[0]?.owed[0]).toMatchObject({ who: 'bob', where: 'inline', kind: 'person', path: 'src/a.ts' });
  });

  test('a thread I answered last, or one that is resolved, is not owed', () => {
    const answered = thread([comment('bob', '2026-10-21T00:00:00Z'), comment(ME, '2026-10-22T00:00:00Z')]);
    const resolved = thread([comment('bob', '2026-10-21T00:00:00Z')], true);
    expect(run([pr({ reviewThreads: { nodes: [answered, resolved] } })]).prs[0]?.owed).toEqual([]);
  });

  test('a thread whose last word is my reply still pending is drafted, not owed; a sent reply is neither', () => {
    const pending = { ...comment(ME, '2026-10-22T00:00:00Z'), pullRequestReview: { state: 'PENDING' } };
    const sent = { ...comment(ME, '2026-10-22T00:00:00Z'), pullRequestReview: { state: 'COMMENTED' } };
    const drafted = { ...thread([comment('bob', '2026-10-21T00:00:00Z')]), last: { nodes: [pending] } };
    const answered = { ...thread([comment('bob', '2026-10-21T00:00:00Z')]), last: { nodes: [sent] } };
    const mine = { ...thread([pending]), last: { nodes: [pending] } };
    const sweep = run([pr({ reviewThreads: { nodes: [drafted, answered, mine] } })]);
    // A new comment of mine in the pending review is not a reply waiting to be sent.
    expect(sweep.prs[0]).toMatchObject({ owed: [], drafted: 1 });
    expect(tally(sweep).drafted).toBe(1);
  });

  test("on someone else's PR, only threads I took part in count", () => {
    const joined = thread([comment(ME, '2026-10-20T00:00:00Z'), comment('bob', '2026-10-21T00:00:00Z')]);
    const notJoined = thread([comment('carol', '2026-10-21T00:00:00Z')]);
    const sweep = run([pr({ author: user('bob'), reviewThreads: { nodes: [joined, notJoined] } })]);
    expect(sweep.prs[0]?.owed.map((item) => item.who)).toEqual(['bob']);
  });

  test('bot threads are owed and marked as bots', () => {
    const sweep = run([
      pr({ reviewThreads: { nodes: [thread([comment('cursor', '2026-10-21T00:00:00Z', 'High', bot('cursor'))])] } })
    ]);
    expect(sweep.prs[0]?.owed[0]?.kind).toBe('bot');
  });
});

describe('owed conversation', () => {
  test('on my PR, comments and review bodies after my last top-level word are owed; bot summaries are not', () => {
    const sweep = run([
      pr({
        comments: {
          nodes: [
            comment('bob', '2026-10-01T00:00:00Z', 'old, answered'),
            comment(ME, '2026-10-02T00:00:00Z', 'answer'),
            comment('bob', '2026-10-03T00:00:00Z', 'follow-up'),
            comment('coderabbitai', '2026-10-04T00:00:00Z', 'summary', bot('coderabbitai'))
          ]
        },
        reviews: {
          nodes: [
            review('carol', 'COMMENTED', '2026-10-05T00:00:00Z', 'ship it after X'),
            review('dave', 'COMMENTED', '2026-10-06T00:00:00Z')
          ]
        }
      })
    ]);
    expect(sweep.prs[0]?.owed.map((item) => [item.who, item.where])).toEqual([
      ['bob', 'conversation'],
      ['carol', 'review']
    ]);
  });

  test("on someone else's PR, only comments that mention me after my last word count", () => {
    const sweep = run([
      pr({
        author: user('bob'),
        comments: {
          nodes: [
            comment('carol', '2026-10-03T00:00:00Z', 'unrelated'),
            comment('carol', '2026-10-04T00:00:00Z', '@alice thoughts?')
          ]
        }
      })
    ]);
    expect(sweep.prs[0]?.owed.map((item) => item.body)).toEqual(['@alice thoughts?']);
  });

  test('a mention of a longer login is not a mention of me', () => {
    const sweep = run([
      pr({ author: user('bob'), comments: { nodes: [comment('carol', '2026-10-04T00:00:00Z', '@alice-bot ping')] } })
    ]);
    expect(sweep.prs[0]?.owed).toEqual([]);
  });

  test('items after `since` are new', () => {
    const sweep = run(
      [pr({ comments: { nodes: [comment('bob', '2026-10-10T00:00:00Z'), comment('bob', '2026-10-25T00:00:00Z')] } })],
      [],
      '2026-10-20T00:00:00Z'
    );
    expect(sweep.prs[0]?.owed.map((item) => item.new)).toEqual([false, true]);
  });

  test('a comment in the cutoff second, before a fractional cutoff, is not new', () => {
    const sweep = run([pr({ comments: { nodes: [comment('bob', '2026-10-20T00:00:00Z')] } })], [], '2026-10-20T00:00:00.900Z');
    expect(sweep.prs[0]?.owed.map((item) => item.new)).toEqual([false]);
  });
});

describe('review state', () => {
  const theirs = (overrides: Partial<PrNode>) => pr({ author: user('bob'), ...overrides });

  test('requested and never reviewed is owed; a draft is not', () => {
    const requests = { nodes: [{ requestedReviewer: user(ME) }] };
    expect(run([theirs({ reviewRequests: requests })]).prs[0]?.review).toBe('owed');
    expect(run([theirs({ reviewRequests: requests, isDraft: true })]).prs[0]?.review).toBe('none');
  });

  test('with every teammate, an unrequested PR I never reviewed is owed; a draft, or one I reviewed and nothing moved, is not', () => {
    const everyTeammate = (prs: PrNode[]) =>
      classify({ login: ME, repo: 'acme/app', since: null, fetchedAt: '2026-10-28T00:00:00Z', prs, issues: [], everyTeammate: true });
    expect(run([theirs({})]).prs[0]?.review, 'without it, an unrequested PR waits for a request').toBe('none');
    expect(everyTeammate([theirs({})]).prs[0]?.review).toBe('owed');
    expect(everyTeammate([theirs({ isDraft: true })]).prs[0]?.review).toBe('none');
    expect(everyTeammate([theirs({ reviews: { nodes: [review(ME, 'APPROVED', '2026-10-15T00:00:00Z')] } })]).prs[0]?.review).toBe('none');
  });

  test('a push to a draft makes no re-review due until it leaves draft', () => {
    const pushed = { nodes: [commit('ab12cd34ef56', '2026-10-20T00:00:00Z')] };
    const reviewed = { nodes: [review(ME, 'CHANGES_REQUESTED', '2026-10-15T00:00:00Z')] };
    expect(run([theirs({ commits: pushed, reviews: reviewed, isDraft: true })]).prs[0]?.review).toBe('none');
  });

  test('my own PENDING review wins over everything', () => {
    const sweep = run([
      theirs({
        reviewRequests: { nodes: [{ requestedReviewer: user(ME) }] },
        reviews: { nodes: [review(ME, 'PENDING', null)] }
      })
    ]);
    expect(sweep.prs[0]?.review).toBe('pending');
  });

  test('a pending review left on an older head covers nothing, so the push is owed', () => {
    const pendingOn = (oid: string) => ({ nodes: [{ ...review(ME, 'PENDING', null), commit: { oid } }] });
    const requested = { nodes: [{ requestedReviewer: user(ME) }] };
    expect(run([theirs({ reviewRequests: requested, reviews: pendingOn('ab12cd34ef56') })]).prs[0]?.review).toBe('pending');
    expect(run([theirs({ reviewRequests: requested, reviews: pendingOn('0ld0ld0ld0ld') })]).prs[0]?.review).toBe('owed');
  });

  const at = (oid: string, state: string, submittedAt: string | null) => ({ ...review(ME, state, submittedAt), commit: { oid } });
  const READ = commit('1111111aaaaa', '2026-10-10T00:00:00Z');
  const WORK = commit('2222222bbbbb', '2026-10-20T00:00:00Z');
  const MERGE = commit('3333333ccccc', '2026-10-21T00:00:00Z', 2);
  const branch = (commits: ReturnType<typeof commit>[], ...reviews: ReturnType<typeof at>[]) =>
    run([theirs({ headRefOid: commits.at(-1)?.commit.oid, commits: { nodes: commits }, reviews: { nodes: reviews } })]).prs[0];

  test('new work after my review makes a re-review due, and after my approval only a catch-up', () => {
    const changes = at('1111111aaaaa', 'CHANGES_REQUESTED', '2026-10-15T00:00:00Z');
    const approval = at('1111111aaaaa', 'APPROVED', '2026-10-15T00:00:00Z');
    expect(branch([READ, WORK], changes)?.review).toBe('re-review');
    expect(branch([READ, WORK], approval)?.review).toBe('catch-up');
    expect(branch([READ], approval)?.review).toBe('none');
    const caughtUp = run([theirs({ headRefOid: WORK.commit.oid, commits: { nodes: [READ, WORK] }, reviews: { nodes: [approval] } })]);
    expect(tally(caughtUp).reReviews, "sync's count still includes a catch-up").toBe(1);
  });

  test('a comment I leave after approving keeps the approval; changes requested or a dismissal end it', () => {
    const approval = at('1111111aaaaa', 'APPROVED', '2026-10-15T00:00:00Z');
    const then = (state: string) => branch([READ, WORK], approval, at('1111111aaaaa', state, '2026-10-16T00:00:00Z'))?.review;
    expect(then('COMMENTED')).toBe('catch-up');
    expect(then('CHANGES_REQUESTED')).toBe('re-review');
    expect(then('DISMISSED')).toBe('re-review');
  });

  test('a pending review of mine on an older head is a stale draft; one on the head, or a submitted one, is not', () => {
    const draftOn = (oid: string) => run([theirs({ reviews: { nodes: [{ ...at(oid, 'PENDING', null), createdAt: '2026-10-12T00:00:00Z' }] } })]).prs[0];
    expect(draftOn('1111111aaaaa')?.staleDraftAt).toBe('2026-10-12T00:00:00Z');
    expect(draftOn('ab12cd34ef56')?.staleDraftAt).toBe('');
    expect(run([theirs({ reviews: { nodes: [at('1111111aaaaa', 'COMMENTED', '2026-10-15T00:00:00Z')] } })]).prs[0]?.staleDraftAt).toBe('');
  });

  test('a branch reset onto its base has no commits, and still has a head', () => {
    expect(run([theirs({ commits: { nodes: [] } })]).prs[0]?.workHeads).toEqual(['ab12cd34ef56']);
  });

  test('merging the base in owes nothing, on a submitted review or a pending one, until work follows it', () => {
    const changes = at('1111111aaaaa', 'CHANGES_REQUESTED', '2026-10-15T00:00:00Z');
    const pending = at('1111111aaaaa', 'PENDING', null);
    expect(branch([READ, MERGE], changes)).toMatchObject({ review: 'none', workHeads: ['1111111aaaaa', '3333333ccccc'] });
    expect(branch([READ, MERGE], pending)?.review).toBe('pending');
    expect(branch([READ, MERGE, WORK], changes)).toMatchObject({ review: 're-review', workHeads: ['2222222bbbbb'] });
  });

  test('work pushed late still counts by its place after the commit I read, not by its date', () => {
    const early = commit('4444444ddddd', '2026-10-12T00:00:00Z');
    expect(branch([READ, early], at('1111111aaaaa', 'COMMENTED', '2026-10-15T00:00:00Z'))?.review).toBe('re-review');
  });

  test('when a force-push drops the commit I read, the dates decide', () => {
    const gone = at('0000000eeeee', 'COMMENTED', '2026-10-15T00:00:00Z');
    expect(branch([READ, WORK], gone)?.review).toBe('re-review');
    expect(branch([READ], gone)?.review).toBe('none');
  });

  test('re-requested after a review is a re-review', () => {
    const sweep = run([
      theirs({
        reviewRequests: { nodes: [{ requestedReviewer: user(ME) }] },
        reviews: { nodes: [review(ME, 'APPROVED', '2026-10-15T00:00:00Z')] }
      })
    ]);
    expect(sweep.prs[0]?.review).toBe('re-review');
  });

  test('a request is dated by the newest event naming me, by my last word when none was read, and not at all once it ends', () => {
    const asked = (login: string, createdAt: string) => ({ createdAt, requestedReviewer: user(login) });
    const events = { nodes: [asked(ME, '2026-10-12T00:00:00Z'), asked(ME, '2026-10-18T00:00:00Z'), asked('bob', '2026-10-19T00:00:00Z')] };
    const requested = {
      reviewRequests: { nodes: [{ requestedReviewer: user(ME) }] },
      reviews: { nodes: [review(ME, 'APPROVED', '2026-10-15T00:00:00Z')] }
    };
    const requestedAt = (fields: Partial<PrNode>) => run([theirs(fields)]).prs[0]?.requestedAt;
    expect(requestedAt({ ...requested, timelineItems: events })).toBe('2026-10-18T00:00:00Z');
    expect(requestedAt(requested)).toBe('2026-10-15T00:00:00Z');
    expect(requestedAt({ timelineItems: events })).toBe('');
  });

  test('my own PR never owes a review', () => {
    expect(run([pr({ reviewRequests: { nodes: [{ requestedReviewer: user(ME) }] } })]).prs[0]?.review).toBe('none');
  });

  test('I last spoke at my newest review, pending included, or comment, and never when I said nothing', () => {
    const spoke = (fields: Partial<PrNode>) => run([theirs(fields)]).prs[0]?.spokeAt;
    expect(spoke({})).toBe('');
    expect(
      spoke({
        reviews: { nodes: [review(ME, 'APPROVED', '2026-10-15T00:00:00Z'), review('bob', 'COMMENTED', '2026-10-25T00:00:00Z')] },
        comments: { nodes: [comment(ME, '2026-10-12T00:00:00Z')] }
      })
    ).toBe('2026-10-15T00:00:00Z');
    expect(spoke({ reviews: { nodes: [{ ...review(ME, 'PENDING', null), createdAt: '2026-10-20T00:00:00Z' }] } })).toBe(
      '2026-10-20T00:00:00Z'
    );
  });
});

describe('issues and linking', () => {
  test('an issue assigned to me owes comments after my last; an unrelated issue only mentions', () => {
    const assigned = issue({
      comments: { nodes: [comment(ME, '2026-10-01T00:00:00Z'), comment('bob', '2026-10-02T00:00:00Z')] }
    });
    const other = issue({
      number: 51,
      author: user('bob'),
      assignees: { nodes: [] },
      comments: {
        nodes: [
          comment('bob', '2026-10-02T00:00:00Z', 'no mention'),
          comment('bob', '2026-10-03T00:00:00Z', 'cc @alice')
        ]
      }
    });
    const sweep = run([], [assigned, other]);
    expect(sweep.issues.find((item) => item.number === 50)?.owed.map((item) => item.who)).toEqual(['bob']);
    expect(sweep.issues.find((item) => item.number === 51)?.owed.map((item) => item.body)).toEqual(['cc @alice']);
  });

  test('a PR links to the issues it closes or references, and the issue lists the PR', () => {
    const sweep = run(
      [
        pr({
          number: 7,
          body: 'Closes the code half of #50. See also #9.',
          closingIssuesReferences: { nodes: [{ number: 12 }] }
        })
      ],
      [issue()]
    );
    expect(sweep.prs[0]?.issues).toEqual([9, 12, 50]);
    expect(sweep.issues[0]?.prs).toEqual([7]);
  });
});

describe('since', () => {
  test('an offset timestamp is normalized to UTC, so comments compare against it correctly', () => {
    const since = sinceOf('2026-10-28T13:30:00+08:00');
    expect(since).toBe('2026-10-28T05:30:00.000Z');
    const sweep = run([pr({ comments: { nodes: [comment('bob', '2026-10-28T06:00:00Z')] } })], [], since);
    expect(sweep.prs[0]?.owed[0]?.new).toBe(true);
  });

  test('no since means a first sweep, and a malformed one is refused', () => {
    expect(sinceOf(undefined)).toBeNull();
    expect(() => sinceOf('last tuesday')).toThrow('Invalid since');
  });
});

describe('counts', () => {
  test('tally counts owed replies, new and bot ones, each review state, and only my own conflicts', () => {
    const theirs = (number: number, overrides: Partial<PrNode>) => pr({ number, author: user('bob'), ...overrides });
    const sweep = run(
      [
        pr({
          number: 1,
          mergeable: 'CONFLICTING',
          reviewThreads: {
            nodes: [
              thread([comment('bob', '2026-10-25T00:00:00Z')]),
              thread([comment('cursor', '2026-10-10T00:00:00Z', 'High', bot('cursor'))])
            ]
          }
        }),
        theirs(2, { mergeable: 'CONFLICTING', reviewRequests: { nodes: [{ requestedReviewer: user(ME) }] } }),
        theirs(3, { reviews: { nodes: [review(ME, 'PENDING', null)] } })
      ],
      [issue({ comments: { nodes: [comment('bob', '2026-10-26T00:00:00Z')] } })],
      '2026-10-20T00:00:00Z'
    );
    expect(tally(sweep)).toEqual({
      replies: 3,
      newReplies: 2,
      fromBots: 1,
      reviews: 1,
      reReviews: 0,
      pendingReviews: 1,
      drafted: 0,
      conflicts: 1
    });
  });
});

describe('failing checks', () => {
  test("reads only the operator's own PRs, keeps the failing checks, and carries the note", async () => {
    const sweep = run([pr({ number: 7 }), pr({ number: 8, author: user('bob') })]);
    const reads: number[] = [];
    const row = (name: string, bucket: string) => ({
      name,
      state: '',
      bucket,
      link: `https://ci/${name}`,
      workflow: 'CI',
      event: 'pull_request',
      startedAt: '',
      completedAt: '',
      description: ''
    });
    const checked = await withFailingChecks(sweep, async (number) => {
      reads.push(number);
      return { checks: [row('test', 'fail'), row('lint', 'pass')], note: 'read another way' };
    });
    expect(reads, "a teammate's red build is theirs to fix").toEqual([7]);
    expect(checked.prs.map(({ number, failingChecks }) => [number, failingChecks])).toEqual([
      [8, []],
      [7, [{ name: 'test', link: 'https://ci/test' }]]
    ]);
    expect(checked.checksNote).toBe('read another way');
  });

  test("a PR whose checks can't be read is never read as passing", async () => {
    const refused = await withFailingChecks(run([pr({ number: 7 })]), () => Promise.reject(new Error('HTTP 403: Resource not accessible')));
    expect(refused.prs[0]?.failingChecks).toBeNull();
    expect(refused.checksNote).toBe('');
  });
});
