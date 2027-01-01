/**
 * `github_sweep` — everything on one repo that is waiting on the operator, decided from GitHub's own
 * fields: unresolved threads whose last word isn't theirs, comments after their last one, review
 * requests they haven't answered, re-reviews a push has made due, and their own reviews left PENDING.
 * Read-only; the engineer skill's github-sweep playbook drafts the replies and renders the page.
 */
import { daysAgoDate } from '@/shared/date';
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { untrusted } from '@/shared/untrusted';
import { operatorGithubLogin } from '@/status/collect';
import { z } from 'zod';
import { type PrChecks, prChecks, repoField, resolveRepo, runGh } from './reads';

const LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const BODY_LIMIT = 600;
const KNOWN_BOTS = new Set(['cursor', 'coderabbitai']);
const SEARCH_LIMIT = 50;

interface Actor {
  __typename?: string;
  login?: string;
}

interface CommentNode {
  author: Actor | null;
  body: string;
  createdAt: string;
  url: string;
}

interface ReviewNode extends CommentNode {
  state: string;
  submittedAt: string | null;
  commit?: { oid: string } | null;
}

interface LastComment extends CommentNode {
  pullRequestReview?: { state: string } | null;
}

interface ThreadNode {
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  authors: { nodes: { author: Actor | null }[] };
  last: { nodes: LastComment[] };
}

interface Connection<Node> {
  pageInfo?: { hasNextPage?: boolean; hasPreviousPage?: boolean };
  nodes: Node[];
}

interface CommitNode {
  oid: string;
  committedDate: string;
  parents: { totalCount: number };
}

export interface PrNode {
  __typename: 'PullRequest';
  number: number;
  title: string;
  url: string;
  body: string;
  isDraft: boolean;
  mergeable: string;
  reviewDecision: string | null;
  author: Actor | null;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  closingIssuesReferences: { nodes: { number: number }[] };
  reviewRequests: { nodes: { requestedReviewer: Actor | null }[] };
  timelineItems: { nodes: { createdAt: string; requestedReviewer: Actor | null }[] };
  commits: { nodes: { commit: CommitNode }[] };
  comments: Connection<CommentNode>;
  reviews: Connection<ReviewNode>;
  reviewThreads: Connection<ThreadNode>;
}

export interface IssueNode {
  __typename: 'Issue';
  number: number;
  title: string;
  url: string;
  author: Actor | null;
  assignees: { nodes: Actor[] };
  comments: Connection<CommentNode>;
}

export interface Owed {
  id: string;
  url: string;
  who: string;
  kind: 'person' | 'bot';
  at: string;
  where: 'inline' | 'conversation' | 'review' | 'issue';
  body: string;
  new: boolean;
  path?: string;
  line?: number | null;
  outdated?: boolean;
}

/** `catch-up` is work pushed since the operator approved: the approval stands, through any comment they left after it. */
export type ReviewState = 'pending' | 'owed' | 're-review' | 'catch-up' | 'none';

export interface SweepPr {
  number: number;
  title: string;
  url: string;
  author: string;
  mine: boolean;
  draft: boolean;
  mergeable: string;
  reviewDecision: string | null;
  head: string;
  /** The head commit, so a push is told apart from a comment. */
  headOid: string;
  /** The heads holding the branch's newest work: its last commit that isn't a merge, then the merges after it. */
  workHeads: string[];
  base: string;
  issues: number[];
  review: ReviewState;
  /** When the review now requested of the operator was asked for; '' when none is. */
  requestedAt: string;
  /** When the operator began a pending review that sits on an older head, which blocks a new draft; '' when none does. */
  staleDraftAt: string;
  owed: Owed[];
  /** When the operator last spoke on the PR (a review, a pending one included, or a comment); '' when they never did. */
  spokeAt: string;
  /** Threads whose last word is the operator's reply still sitting in their pending review: answered, not yet sent. */
  drafted: number;
  /** On the operator's own PR, the checks failing on its head commit; empty when none fail, null when they couldn't be read. */
  failingChecks: { name: string; link: string }[] | null;
}

export interface SweepIssue {
  number: number;
  title: string;
  url: string;
  author: string;
  assignees: string[];
  mine: boolean;
  prs: number[];
  owed: Owed[];
}

export interface Sweep {
  login: string;
  repo: string;
  fetchedAt: string;
  since: string | null;
  prs: SweepPr[];
  issues: SweepIssue[];
  truncated: string[];
  /** Set when the checks were read another way (a fine-grained token): what that way can't list. */
  checksNote: string;
}

export interface SweepCounts {
  replies: number;
  newReplies: number;
  fromBots: number;
  reviews: number;
  reReviews: number;
  pendingReviews: number;
  drafted: number;
  conflicts: number;
}

const loginOf = (actor: Actor | null): string => actor?.login ?? 'ghost';

const isBot = (actor: Actor | null): boolean =>
  actor?.__typename === 'Bot' || KNOWN_BOTS.has(loginOf(actor).toLowerCase());

const same = (actor: Actor | null, login: string): boolean => loginOf(actor).toLowerCase() === login.toLowerCase();

const mentions = (body: string, login: string): boolean => new RegExp(`(^|[^\\w-])@${login}(?![\\w-])`, 'i').test(body);

const clip = (text: string): string => (text.length > BODY_LIMIT ? `${text.slice(0, BODY_LIMIT)}…` : text);

const fragment = (url: string): string => url.slice(url.indexOf('#') + 1);

// Compared as instants: GitHub's `…:00Z` and a `…:00.900Z` cutoff sort wrongly as strings.
const isNew = (at: string, since: string | null): boolean => since !== null && Date.parse(at) > Date.parse(since);

const owedFrom = (
  comment: CommentNode,
  where: Owed['where'],
  since: string | null,
  extra: Pick<Owed, 'path' | 'line' | 'outdated'> = {}
): Owed => ({
  id: fragment(comment.url),
  url: comment.url,
  who: loginOf(comment.author),
  kind: isBot(comment.author) ? 'bot' : 'person',
  at: comment.createdAt,
  where,
  body: clip(comment.body.trim()),
  new: isNew(comment.createdAt, since),
  ...extra
});

// A reply waiting in the pending review: someone else spoke in the thread, and the operator's unsent word is the last.
// A new comment of their own in that review isn't a reply, so a thread only they wrote in doesn't count.
const draftedThreads = (pr: PrNode, login: string): number =>
  pr.reviewThreads.nodes.filter(
    (thread) =>
      !thread.isResolved &&
      thread.authors.nodes.some(({ author }) => !same(author, login)) &&
      thread.last.nodes.some((last) => same(last.author, login) && last.pullRequestReview?.state === 'PENDING')
  ).length;

const latest = (stamps: string[]): string => stamps.reduce((max, stamp) => (stamp > max ? stamp : max), '');

/**
 * Unresolved threads where the last word isn't the operator's. On their own PR every such thread is
 * owed; on someone else's, only threads they took part in.
 */
const threadOwed = (pr: PrNode, login: string, mine: boolean, since: string | null): Owed[] =>
  pr.reviewThreads.nodes
    .filter((thread) => !thread.isResolved)
    .filter((thread) => mine || thread.authors.nodes.some(({ author }) => same(author, login)))
    .flatMap((thread) =>
      thread.last.nodes
        .filter((last) => !same(last.author, login))
        .map((last) =>
          owedFrom(last, 'inline', since, { path: thread.path, line: thread.line, outdated: thread.isOutdated })
        )
    );

/**
 * Comments from people after the operator's last word that still need them: every one on their own
 * PR or issue, only mentions elsewhere. Bots' top-level posts are summaries, not questions.
 */
const afterLastMine = <Item extends { comment: CommentNode }>(items: Item[], login: string, mine: boolean): Item[] => {
  const lastMine = latest(
    items.filter(({ comment }) => same(comment.author, login)).map(({ comment }) => comment.createdAt)
  );
  return items.filter(
    ({ comment }) =>
      !same(comment.author, login) &&
      !isBot(comment.author) &&
      comment.createdAt > lastMine &&
      (mine || mentions(comment.body, login))
  );
};

const conversationOwed = (pr: PrNode, login: string, mine: boolean, since: string | null): Owed[] => {
  const topLevel = [
    ...pr.comments.nodes.map((comment) => ({ comment, where: 'conversation' as const })),
    // An empty review body only carries inline threads; a pending one isn't visible to anyone else.
    ...pr.reviews.nodes
      .filter((review) => review.state !== 'PENDING' && review.body.trim())
      .map((review) => ({
        comment: { ...review, createdAt: review.submittedAt ?? review.createdAt },
        where: 'review' as const
      }))
  ];
  return afterLastMine(topLevel, login, mine)
    .sort((left, right) => left.comment.createdAt.localeCompare(right.comment.createdAt))
    .map(({ comment, where }) => owedFrom(comment, where, since));
};

const isMerge = (commit: CommitNode): boolean => commit.parents.totalCount > 1;

const commitsOf = (pr: PrNode): CommitNode[] => pr.commits.nodes.map(({ commit }) => commit);

const workHeads = (pr: PrNode): string[] => {
  const commits = commitsOf(pr);
  const newest = commits.findLastIndex((commit) => !isMerge(commit));
  // A branch reset onto its base has no commits, only a head.
  return commits.length ? commits.slice(Math.max(newest, 0)).map(({ oid }) => oid) : [pr.headRefOid];
};

// Whether the branch got work of its own since `review`. A merge is none, so an edit made resolving its conflicts goes
// unseen. A force-push, or a branch longer than the read, loses the commit reviewed, so the dates decide instead.
const workSince = (pr: PrNode, review: ReviewNode): boolean => {
  const oid = review.commit?.oid ?? '';
  if (workHeads(pr).includes(oid)) {
    return false;
  }
  const commits = commitsOf(pr);
  const at = review.submittedAt ?? review.createdAt;
  return (
    commits.some((commit) => commit.oid === oid) ||
    commits.some((commit) => !isMerge(commit) && commit.committedDate > at)
  );
};

const reviewsBy = (pr: PrNode, login: string): ReviewNode[] =>
  pr.reviews.nodes.filter((review) => same(review.author, login));

const submittedBy = (pr: PrNode, login: string): ReviewNode[] =>
  reviewsBy(pr, login)
    .filter((review) => review.submittedAt)
    .toSorted((left, right) => (left.submittedAt ?? '').localeCompare(right.submittedAt ?? ''));

const isRequested = (pr: PrNode, login: string): boolean =>
  pr.reviewRequests.nodes.some((request) => same(request.requestedReviewer, login));

// GitHub keeps an approval through a later comment; only a change request or a dismissal ends it.
const isApproved = (pr: PrNode, login: string): boolean =>
  submittedBy(pr, login).findLast(({ state }) => state !== 'COMMENTED')?.state === 'APPROVED';

// A draft isn't ready for review: nothing is owed on it, a request or a push included, until it leaves draft. With
// `everyTeammate`, a teammate's PR is owed until the operator has reviewed it, whether or not it requests them. A pending
// review covers nothing once work was pushed after it: the PR is judged as if it weren't there.
const reviewState = (pr: PrNode, login: string, everyTeammate: boolean): ReviewState => {
  if (reviewsBy(pr, login).some((review) => review.state === 'PENDING' && (!review.commit || !workSince(pr, review)))) {
    return 'pending';
  }
  if (pr.isDraft) {
    return 'none';
  }
  const last = submittedBy(pr, login).at(-1);
  if (isRequested(pr, login) || (everyTeammate && !last)) {
    return last ? 're-review' : 'owed';
  }
  if (!last || !workSince(pr, last)) {
    return 'none';
  }
  return isApproved(pr, login) ? 'catch-up' : 're-review';
};

// A reply in a thread is part of a review, so reviews and conversation comments hold every word the operator said.
const spokeAt = (pr: PrNode, login: string): string =>
  latest([
    ...reviewsBy(pr, login).map((review) => review.submittedAt ?? review.createdAt),
    ...pr.comments.nodes.filter((comment) => same(comment.author, login)).map((comment) => comment.createdAt)
  ]);

// Submitting a review ends its request, so one standing with no event read came after the operator last spoke.
const requestedAt = (pr: PrNode, login: string): string =>
  isRequested(pr, login)
    ? latest(
        pr.timelineItems.nodes
          .filter((event) => same(event.requestedReviewer, login))
          .map(({ createdAt }) => createdAt)
      ) || spokeAt(pr, login)
    : '';

const referencedIssues = (pr: PrNode): number[] =>
  [
    ...new Set([
      ...pr.closingIssuesReferences.nodes.map((issue) => issue.number),
      ...[...(pr.body ?? '').matchAll(/(?:^|[^\w&/])#(\d+)\b/g)].map((match) => Number(match[1]))
    ])
  ]
    .filter((number) => number !== pr.number)
    .sort((left, right) => left - right);

const classifyPr = (node: PrNode, login: string, since: string | null, everyTeammate: boolean): SweepPr => {
  const mine = same(node.author, login);
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: loginOf(node.author),
    mine,
    draft: node.isDraft,
    mergeable: node.mergeable,
    reviewDecision: node.reviewDecision,
    head: node.headRefName,
    headOid: node.headRefOid,
    workHeads: workHeads(node),
    base: node.baseRefName,
    issues: referencedIssues(node),
    review: mine ? 'none' : reviewState(node, login, everyTeammate),
    requestedAt: requestedAt(node, login),
    staleDraftAt: latest(
      reviewsBy(node, login)
        .filter((review) => review.state === 'PENDING' && review.commit && review.commit.oid !== node.headRefOid)
        .map(({ createdAt }) => createdAt)
    ),
    owed: [...threadOwed(node, login, mine, since), ...conversationOwed(node, login, mine, since)],
    spokeAt: spokeAt(node, login),
    drafted: draftedThreads(node, login),
    failingChecks: []
  };
};

const classifyIssue = (node: IssueNode, login: string, since: string | null, prs: SweepPr[]): SweepIssue => {
  const assignees = node.assignees.nodes.map(loginOf);
  const mine = same(node.author, login) || node.assignees.nodes.some((assignee) => same(assignee, login));
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: loginOf(node.author),
    assignees,
    mine,
    prs: prs.filter((pr) => pr.issues.includes(node.number)).map((pr) => pr.number),
    owed: afterLastMine(
      node.comments.nodes.map((comment) => ({ comment })),
      login,
      mine
    ).map(({ comment }) => owedFrom(comment, 'issue', since))
  };
};

const truncation = (pr: PrNode): string[] =>
  [
    pr.comments.pageInfo?.hasPreviousPage && `#${pr.number} conversation comments`,
    pr.reviews.pageInfo?.hasPreviousPage && `#${pr.number} reviews`,
    pr.reviewThreads.pageInfo?.hasNextPage && `#${pr.number} review threads`
  ].filter((note): note is string => Boolean(note));

/** Decide what is owed from already-fetched nodes. Pure, so the rules are testable without GitHub. */
export const classify = (input: {
  login: string;
  repo: string;
  since: string | null;
  fetchedAt: string;
  prs: PrNode[];
  issues: IssueNode[];
  truncated?: string[];
  everyTeammate?: boolean;
}): Sweep => {
  const prs = input.prs
    .map((pr) => classifyPr(pr, input.login, input.since, input.everyTeammate === true))
    .sort((left, right) => right.number - left.number);
  const issues = input.issues
    .map((issue) => classifyIssue(issue, input.login, input.since, prs))
    .sort((left, right) => right.number - left.number);
  return {
    login: input.login,
    repo: input.repo,
    fetchedAt: input.fetchedAt,
    since: input.since,
    prs,
    issues,
    truncated: [
      ...(input.truncated ?? []),
      ...input.prs.flatMap(truncation),
      ...input.issues.filter((issue) => issue.comments.pageInfo?.hasPreviousPage).map((issue) => `#${issue.number} comments`)
    ],
    checksNote: ''
  };
};

/**
 * The sweep as numbers only, for an unattended caller such as sync: no comment text, no titles.
 * `conflicts` counts only the operator's own PRs.
 */
export const tally = (sweep: Sweep): SweepCounts => {
  const owed = [...sweep.prs, ...sweep.issues].flatMap((item) => item.owed);
  const inReview = (state: ReviewState): number => sweep.prs.filter((pr) => pr.review === state).length;
  return {
    replies: owed.length,
    newReplies: owed.filter((item) => item.new).length,
    fromBots: owed.filter((item) => item.kind === 'bot').length,
    reviews: inReview('owed'),
    reReviews: inReview('re-review') + inReview('catch-up'),
    pendingReviews: inReview('pending'),
    drafted: sweep.prs.reduce((sum, pr) => sum + pr.drafted, 0),
    conflicts: sweep.prs.filter((pr) => pr.mine && pr.mergeable === 'CONFLICTING').length
  };
};

const ACTOR = '{ __typename login }';
const COMMENT = `{ author ${ACTOR} body createdAt url }`;
const LAST_COMMENT = `{ author ${ACTOR} body createdAt url pullRequestReview { state } }`;

// A thread needs only who took part plus its last comment in full, so long bot threads don't ship every body.
const searchDocument = (fields: string): string => `
query($q: String!, $first: Int!) {
  search(query: $q, type: ISSUE, first: $first) {
    pageInfo { hasNextPage }
    nodes { __typename ${fields} }
  }
}`;

const PR_SEARCH = searchDocument(`... on PullRequest {
  number title url body isDraft mergeable reviewDecision headRefName headRefOid baseRefName
  author ${ACTOR}
  closingIssuesReferences(first: 10) { nodes { number } }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } } } }
  timelineItems(last: 20, itemTypes: [REVIEW_REQUESTED_EVENT]) {
    nodes { ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login } } } }
  }
  commits(last: 50) { nodes { commit { oid committedDate parents(first: 1) { totalCount } } } }
  comments(last: 60) { pageInfo { hasPreviousPage } nodes ${COMMENT} }
  reviews(last: 60) { pageInfo { hasPreviousPage } nodes { author ${ACTOR} state body submittedAt createdAt url commit { oid } } }
  reviewThreads(first: 80) {
    pageInfo { hasNextPage }
    nodes {
      isResolved isOutdated path line
      authors: comments(first: 40) { nodes { author ${ACTOR} } }
      last: comments(last: 1) { nodes ${LAST_COMMENT} }
    }
  }
}`);

const ISSUE_SEARCH = searchDocument(`... on Issue {
  number title url
  author ${ACTOR}
  assignees(first: 10) { nodes { login } }
  comments(last: 60) { pageInfo { hasPreviousPage } nodes ${COMMENT} }
}`);

interface SearchResult {
  data?: { search: { pageInfo: { hasNextPage: boolean }; nodes: (PrNode | IssueNode | object)[] } };
  errors?: { message: string }[];
}

const search = async (repo: string, query: string): Promise<{ nodes: (PrNode | IssueNode)[]; more: boolean }> => {
  const stdout = await runGh(repo, [
    'api',
    'graphql',
    '-f',
    `query=${query.startsWith('is:pr') ? PR_SEARCH : ISSUE_SEARCH}`,
    '-f',
    `q=repo:${repo} ${query}`,
    '-F',
    `first=${SEARCH_LIMIT}`
  ]);
  const parsed = JSON.parse(stdout) as SearchResult;
  if (!parsed.data) {
    throw new Error(
      `GitHub search failed for "${query}": ${parsed.errors?.map((error) => error.message).join('; ') ?? 'no data'}`
    );
  }
  const nodes = parsed.data.search.nodes.filter(
    (node): node is PrNode | IssueNode =>
      '__typename' in node && (node.__typename === 'PullRequest' || node.__typename === 'Issue')
  );
  return { nodes, more: parsed.data.search.pageInfo.hasNextPage };
};

/** One node per number: a PR found by several searches (authored and involved, say) is classified once. */
const unique = <Node extends { number: number }>(nodes: Node[]): Node[] => [
  ...new Map(nodes.map((node) => [node.number, node])).values()
];

export const sinceOf = (given: string | undefined): string | null => {
  if (given === undefined) {
    return null;
  }
  const at = new Date(given);
  if (Number.isNaN(at.getTime())) {
    throw new Error(`Invalid since (expected an ISO timestamp): ${given}`);
  }
  return at.toISOString();
};

const operatorLogin = (given: string | undefined): string => {
  const raw = (given ?? operatorGithubLogin()).replace(/[`@]/g, '').trim();
  if (!raw) {
    throw new Error('No GitHub login: pass `login`, or add `**GitHub login:** <login>` to USER.md.');
  }
  if (!LOGIN_RE.test(raw)) {
    throw new Error(`Invalid GitHub login: ${raw}`);
  }
  return raw;
};

const NONE: PrChecks = { checks: [], note: '' };

/**
 * The sweep with each of the operator's own PRs' failing checks; a teammate's red build is theirs to fix.
 */
export const withFailingChecks = async (sweep: Sweep, read: (number: number) => Promise<PrChecks>): Promise<Sweep> => {
  const checked = await Promise.all(
    sweep.prs.map(async (pr) => {
      const checks = pr.mine ? await read(pr.number).catch(() => null) : NONE;
      const failingChecks = checks
        ? checks.checks.filter(({ bucket }) => bucket === 'fail').map(({ name, link }) => ({ name, link }))
        : null;
      return { pr: { ...pr, failingChecks }, note: checks?.note ?? '' };
    })
  );
  return { ...sweep, prs: checked.map(({ pr }) => pr), checksNote: checked.find(({ note }) => note)?.note ?? '' };
};

/**
 * Everything on one repo waiting on the operator, read and classified: what `github_sweep` returns before it is
 * reduced to counts or wrapped as untrusted text.
 */
export const sweepRepo = async ({
  repo,
  login,
  since,
  windowDays,
  everyTeammate = false,
  prs,
  checks = true
}: {
  repo?: string;
  login?: string;
  since?: string;
  windowDays?: number;
  everyTeammate?: boolean;
  /** Only pull requests that aren't drafts, and only the operator's own (`mine`) or their teammates' (`theirs`): no issues. */
  prs?: 'mine' | 'theirs';
  /** Read the failing checks on the operator's own pull requests (default true). */
  checks?: boolean;
}): Promise<Sweep> => {
  const target = await resolveRepo(repo);
  const user = operatorLogin(login);
  const from = sinceOf(since);
  const after = daysAgoDate(windowDays ?? 21);
  const open = prs ? 'is:pr is:open -is:draft' : 'is:pr is:open';
  const mine = [`${open} author:${user}`];
  const theirs = [
    `${open} review-requested:${user}`,
    `${open} involves:${user} -author:${user} updated:>=${after}`,
    ...(everyTeammate ? [`is:pr is:open -is:draft -author:${user}`] : [])
  ];
  const issues = [
    `is:issue is:open assignee:${user}`,
    `is:issue is:open author:${user}`,
    `is:issue is:open involves:${user} -author:${user} -assignee:${user} updated:>=${after}`
  ];
  const queries = prs === 'mine' ? mine : prs === 'theirs' ? theirs : [...mine, ...theirs, ...issues];
  const results = await Promise.all(queries.map(async (query) => ({ query, ...(await search(target, query)) })));
  const nodes = results.flatMap((result) => result.nodes);
  const sweep = classify({
    login: user,
    repo: target,
    since: from,
    fetchedAt: new Date().toISOString(),
    prs: unique(nodes.filter((node): node is PrNode => node.__typename === 'PullRequest')),
    issues: unique(nodes.filter((node): node is IssueNode => node.__typename === 'Issue')),
    everyTeammate,
    truncated: results
      .filter((result) => result.more)
      .map((result) => `search "${result.query}" has more than ${SEARCH_LIMIT} results`)
  });
  return checks ? withFailingChecks(sweep, (number) => prChecks(target, number)) : sweep;
};

export const tools: ToolDef[] = [
  defineTool({
    name: 'github_sweep',
    description:
      "Everything on one repo waiting on the operator (read-only): their open PRs, PRs requesting their review, PRs and issues they're involved in, and open issues assigned to or opened by them. Each comes back with conflicts-with-main, review state (owed, re-review after a push that isn't only a merge, catch-up when that push came after their approval, their own review left PENDING), the checks failing on their own PRs, the comments they owe an answer to (unresolved threads where someone else spoke last, comments after their last one, mentions), and `drafted`: threads already answered by a reply still sitting in their pending review, waiting for them to submit. With counts: true it returns only the numbers, never a comment's text. Login defaults to USER.md's GitHub login.",
    inputSchema: {
      ...repoField,
      login: z.string().optional().describe("The operator's GitHub login. Defaults to USER.md's **GitHub login:**."),
      since: z.string().optional().describe('ISO timestamp of the previous sweep; comments after it are flagged new.'),
      windowDays: z
        .number()
        .int()
        .positive()
        .max(90)
        .optional()
        .describe('Lookback for PRs and issues the operator is only involved in (default 21).'),
      counts: z
        .boolean()
        .optional()
        .describe('Numbers only (owed, new, from bots, reviews, re-reviews, pending, own conflicts), no comment text.'),
      everyTeammate: z
        .boolean()
        .optional()
        .describe(
          "Also every open teammate PR that isn't a draft, owed until the operator has reviewed it, whether or not it requests their review."
        )
    },
    handler: async ({ repo, login, since, windowDays, counts, everyTeammate }) => {
      const sweep = await sweepRepo({ repo, login, since, windowDays, everyTeammate });
      const { fetchedAt, truncated } = sweep;
      const body = counts
        ? { login: sweep.login, repo: sweep.repo, fetchedAt, since: sweep.since, counts: tally(sweep), truncated }
        : sweep;
      return untrusted(`github:sweep:${sweep.repo}`, JSON.stringify(body));
    }
  })
];
