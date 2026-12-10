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
      reviews(states: [PENDING], first: 10) { nodes { id author { login } } }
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
        reviews: z.object({ nodes: z.array(z.object({ id: z.string(), author: z.object({ login: z.string() }).nullable() })) })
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

/** The viewer's pending review on the PR, started when there is none, so a second call adds to the same draft. */
const pendingReview = async (target: string, number: number, summary: string | undefined): Promise<{ id: string; url: string; started: boolean }> => {
  const [owner, name] = target.split('/');
  const { data } = pendingSchema.parse(await graphql(target, PENDING_QUERY, { owner, name, number }));
  const pull = data.repository.pullRequest;
  const mine = pull.reviews.nodes.find((review) => review.author?.login.toLowerCase() === data.viewer.login.toLowerCase());
  if (mine) {
    if (summary !== undefined) {
      await graphql(target, SET_SUMMARY, { pullRequestReviewId: mine.id, body: summary });
    }
    return { id: mine.id, url: pull.url, started: false };
  }
  const started = await graphql(target, START_REVIEW, { pullRequestId: pull.id, body: summary });
  return { id: idAt(started, ['data', 'addPullRequestReview', 'pullRequestReview', 'id']), url: pull.url, started: true };
};

export const draftReview = async ({ repo, number, summary, comments = [], replies = [] }: Draft) => {
  if (comments.length === 0 && replies.length === 0 && summary === undefined) {
    throw new Error('Nothing to draft: pass comments, replies, or a summary.');
  }
  const target = await resolveRepo(repo);
  const review = await pendingReview(target, number, summary);
  const steps = [
    ...comments.map((comment) => ({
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
    ...replies.map((reply) => ({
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
    comments: comments.length,
    replies: replies.length,
    note: 'Pending: only you can see it. Open the PR on GitHub, read it through, and submit the review when it says what you mean.'
  };
};

export const tools: ToolDef[] = [
  defineTool({
    name: 'github_review_draft',
    askOnly: true,
    description:
      "Draft a review on a pull request as your pending review on GitHub: comments on lines of the diff, replies on existing review threads (thread ids from github_pr_comments), and a summary. A pending review is seen by you alone until you submit it on GitHub; this tool never submits, approves or requests changes. A second call adds to the same pending review, and a summary replaces the pending one's. Before replying on a thread, check github_pr_comments for a PENDING reply of yours already there.",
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
