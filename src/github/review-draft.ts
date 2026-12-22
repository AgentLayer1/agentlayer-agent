/**
 * A review drafted on GitHub as the operator's pending review: new comments on lines of the diff, and replies on
 * existing threads. A pending review is visible to its author alone until they submit it on GitHub, so nothing here
 * reaches anyone else. The tool never submits, approves, or requests changes; no such mutation exists in this file.
 */
import { defineTool, type ToolDef } from '@/shared/tool-def';
import { z } from 'zod';
import { repoField, resolveRepo, runGh } from './reads';

/** Every GraphQL operation this tool sends, by name. A test holds the tool to this list. */
export const REVIEW_DRAFT_OPERATIONS = [
  'PendingReview',
  'addPullRequestReview',
  'updatePullRequestReview',
  'addPullRequestReviewThread',
  'addPullRequestReviewThreadReply'
] as const;

const PENDING_QUERY = `
query PendingReview($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id
      url
      headRefOid
      reviews(states: [PENDING], first: 10) {
        nodes { id author { login } body commit { oid } comments(first: 100) { nodes { path line body } } }
      }
      reviewThreads(first: 100) {
        nodes { id comments(last: 1) { nodes { author { login } pullRequestReview { state } } } }
      }
    }
  }
}`;

const START_REVIEW = `
mutation($pullRequestId: ID!, $body: String) {
  addPullRequestReview(input: { pullRequestId: $pullRequestId, body: $body }) { pullRequestReview { id } }
}`;

const SET_SUMMARY = `
mutation($pullRequestReviewId: ID!, $body: String!) {
  updatePullRequestReview(input: { pullRequestReviewId: $pullRequestReviewId, body: $body }) { pullRequestReview { id } }
}`;

const ADD_THREAD = `
mutation($pullRequestReviewId: ID!, $path: String!, $line: Int!, $side: DiffSide!, $startLine: Int, $body: String!) {
  addPullRequestReviewThread(input: {
    pullRequestReviewId: $pullRequestReviewId, path: $path, line: $line, side: $side,
    startLine: $startLine, startSide: $side, body: $body
  }) { thread { id } }
}`;

const ADD_REPLY = `
mutation($pullRequestReviewId: ID!, $threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {
    pullRequestReviewId: $pullRequestReviewId, pullRequestReviewThreadId: $threadId, body: $body
  }) { comment { id url } }
}`;

const pendingSchema = z.object({
  data: z.object({
    viewer: z.object({ login: z.string() }),
    repository: z.object({
      pullRequest: z.object({
        id: z.string(),
        url: z.string(),
        headRefOid: z.string(),
        reviews: z.object({
          nodes: z.array(
            z.object({
              id: z.string(),
              author: z.object({ login: z.string() }).nullable(),
              body: z.string(),
              commit: z.object({ oid: z.string() }).nullable(),
              comments: z.object({ nodes: z.array(z.object({ path: z.string(), line: z.number().nullable(), body: z.string() })) })
            })
          )
        }),
        reviewThreads: z.object({
          nodes: z.array(
            z.object({
              id: z.string(),
              comments: z.object({
                nodes: z.array(
                  z.object({
                    author: z.object({ login: z.string() }).nullable(),
                    pullRequestReview: z.object({ state: z.string() }).nullable()
                  })
                )
              })
            })
          )
        })
      })
    })
  })
});

/** `-f` sends a string, `-F` a number; an absent value is left out so GraphQL reads it as null. */
const variables = (values: Record<string, string | number | undefined>): string[] =>
  Object.entries(values).flatMap(([key, value]) =>
    value === undefined ? [] : [typeof value === 'number' ? '-F' : '-f', `${key}=${value}`]
  );

const graphql = async (target: string, query: string, values: Record<string, string | number | undefined>): Promise<unknown> =>
  JSON.parse(await runGh(target, ['api', 'graphql', '-f', `query=${query}`, ...variables(values)]));

const idAt = (result: unknown, path: readonly string[]): string => {
  const found = path.reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), result);
  if (typeof found !== 'string') {
    throw new Error(`GitHub answered without ${path.join('.')}: ${JSON.stringify(result)}`);
  }
  return found;
};

interface NewComment {
  path: string;
  line: number;
  startLine?: number;
  side?: 'LEFT' | 'RIGHT';
  body: string;
}

interface Reply {
  threadId: string;
  body: string;
}

interface Draft {
  repo?: string;
  number: number;
  summary?: string;
  comments?: readonly NewComment[];
  replies?: readonly Reply[];
}

interface PendingReview {
  id: string;
  url: string;
  started: boolean;
  /** A summary GitHub won't take: it edits no pending review that was started without one. */
  summaryRefused: boolean;
  /** Threads already carrying a pending reply of the viewer's, and the comments already in the draft, as `path:line:body`. */
  answered: ReadonlySet<string>;
  drafted: ReadonlySet<string>;
}

const commentKey = (path: string, line: number | null, body: string): string => `${path}:${line ?? ''}:${body.trim()}`;

/** The viewer's pending review on the PR, started when there is none, so a second call adds to the same draft. */
const pendingReview = async (target: string, number: number, summary: string | undefined): Promise<PendingReview> => {
  const [owner, name] = target.split('/');
  const { data } = pendingSchema.parse(await graphql(target, PENDING_QUERY, { owner, name, number }));
  const pull = data.repository.pullRequest;
  const isViewer = (author: { login: string } | null): boolean => author?.login.toLowerCase() === data.viewer.login.toLowerCase();
  // Answered means the thread's last word is the viewer's pending reply: someone speaking after it makes the thread owed
  // again.
  const answered = new Set(
    pull.reviewThreads.nodes
      .filter((thread) => thread.comments.nodes.some((last) => isViewer(last.author) && last.pullRequestReview?.state === 'PENDING'))
      .map((thread) => thread.id)
  );
  const mine = pull.reviews.nodes.find((review) => isViewer(review.author));
  // Lines are read from the head the caller sees; a draft begun on an older head is anchored to another diff.
  if (mine?.commit && mine.commit.oid !== pull.headRefOid) {
    throw new Error(
      `Your pending review on ${pull.url} was started at ${mine.commit.oid.slice(0, 7)}, before the PR's head ${pull.headRefOid.slice(0, 7)}: submit or discard it on GitHub first, then draft again.`
    );
  }
  if (mine) {
    // GitHub answers "Could not edit a review with a missing body" for one begun without a summary.
    const summaryRefused = summary !== undefined && !mine.body.trim();
    if (summary !== undefined && !summaryRefused) {
      await graphql(target, SET_SUMMARY, { pullRequestReviewId: mine.id, body: summary });
    }
    const drafted = new Set(mine.comments.nodes.map((comment) => commentKey(comment.path, comment.line, comment.body)));
    return { id: mine.id, url: pull.url, started: false, summaryRefused, answered, drafted };
  }
  const started = await graphql(target, START_REVIEW, { pullRequestId: pull.id, body: summary });
  return {
    id: idAt(started, ['data', 'addPullRequestReview', 'pullRequestReview', 'id']),
    url: pull.url,
    started: true,
    summaryRefused: false,
    answered,
    drafted: new Set()
  };
};

export const draftReview = async ({ repo, number, summary, comments = [], replies = [] }: Draft) => {
  if (comments.length === 0 && replies.length === 0 && summary === undefined) {
    throw new Error('Nothing to draft: pass comments, replies, or a summary.');
  }
  const target = await resolveRepo(repo);
  const review = await pendingReview(target, number, summary);
  // A thread already answered in the pending review, or a comment already in it, is left as it is: two drafts never stack.
  const newComments = comments.filter((comment) => !review.drafted.has(commentKey(comment.path, comment.line, comment.body)));
  const newReplies = replies.filter((reply) => !review.answered.has(reply.threadId));
  const steps = [
    ...newComments.map((comment) => ({
      what: `The comment on ${comment.path}:${comment.line}`,
      send: async () =>
        idAt(
          await graphql(target, ADD_THREAD, {
            pullRequestReviewId: review.id,
            path: comment.path,
            line: comment.line,
            side: comment.side ?? 'RIGHT',
            startLine: comment.startLine,
            body: comment.body
          }),
          ['data', 'addPullRequestReviewThread', 'thread', 'id']
        )
    })),
    ...newReplies.map((reply) => ({
      what: `The reply on thread ${reply.threadId}`,
      send: async () =>
        idAt(
          await graphql(target, ADD_REPLY, { pullRequestReviewId: review.id, threadId: reply.threadId, body: reply.body }),
          ['data', 'addPullRequestReviewThreadReply', 'comment', 'id']
        )
    }))
  ];
  // One at a time, so a failure can say how many went in before it.
  await steps.reduce(async (previous, step) => {
    const done = await previous;
    try {
      await step.send();
      return done + 1;
    } catch (error) {
      throw new Error(
        `${step.what} failed after ${done} of ${steps.length} were added to the pending review on ${review.url} (nothing is visible to anyone else): ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }, Promise.resolve(0));
  return {
    ok: true,
    repo: target,
    number,
    url: review.url,
    review: review.id,
    started: review.started,
    comments: newComments.length,
    replies: newReplies.length,
    skipped: [
      ...(review.summaryRefused
        ? ['summary: GitHub edits no pending review begun without one, so paste it into the box when you submit']
        : []),
      ...replies.filter((reply) => review.answered.has(reply.threadId)).map((reply) => `thread ${reply.threadId}: your pending reply is already there`),
      ...comments
        .filter((comment) => review.drafted.has(commentKey(comment.path, comment.line, comment.body)))
        .map((comment) => `${comment.path}:${comment.line}: the same comment is already in your pending review`)
    ],
    ...(summary === undefined ? {} : { summaryToPaste: summary }),
    note: [
      'Pending: only you can see it. Open the PR on GitHub, read it through, and submit the review when it says what you mean.',
      ...(summary === undefined ? [] : ["GitHub's review box can open without the summary: if it is empty, paste `summaryToPaste` into it before submitting."])
    ].join(' ')
  };
};

export const tools: ToolDef[] = [
  defineTool({
    name: 'github_review_draft',
    description:
      "Draft a review on a pull request as your pending review on GitHub: comments on lines of the diff, replies on existing review threads (thread ids from github_pr_comments), and a summary. A pending review is seen by you alone until you submit it on GitHub; this tool never submits, approves or requests changes. A second call adds to the same pending review, and a summary replaces the pending one's; GitHub edits no pending review begun without a summary, so send the summary with the first call (a late one is listed in `skipped`). GitHub's review box can open without a saved summary, so the text comes back as `summaryToPaste` to hand the operator; a reply to a review's body is a pull request comment (github_issue_comment), never a summary. A reply on a thread that already holds your pending reply, or a comment already in the draft, is skipped and listed in `skipped`, so drafts never stack.",
    inputSchema: {
      ...repoField,
      number: z.number().int().positive().describe('Pull request number.'),
      summary: z.string().min(1).optional().describe("The review's top-level text, in Markdown."),
      comments: z
        .array(
          z.object({
            path: z.string().min(1).describe('File path in the repo, as the diff names it.'),
            line: z.number().int().positive().describe('The line the comment sits on (the last line of a range).'),
            startLine: z.number().int().positive().optional().describe('The first line, for a comment on a range.'),
            side: z.enum(['LEFT', 'RIGHT']).optional().describe('RIGHT (default) for the new code, LEFT for removed lines.'),
            body: z.string().min(1)
          })
        )
        .optional(),
      replies: z
        .array(z.object({ threadId: z.string().min(1).describe("A review thread's id, from github_pr_comments."), body: z.string().min(1) }))
        .optional()
    },
    handler: draftReview
  })
];
