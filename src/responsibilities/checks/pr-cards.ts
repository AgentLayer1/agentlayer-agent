import { FOLDERS } from '@/config';
import { configuredRepoSlugs } from '@/github/reads';
import { sweepRepo, type Owed, type ReviewState, type Sweep, type SweepPr } from '@/github/sweep';
import { LIMITS, type ProposalInput } from '@/proposals/rules';
import { pluginName } from '@/shared/naming';
import { countOf } from '@/shared/utils';
import { operatorGithubLogin } from '@/status/collect';
import { truncate } from '@/status/format';
import type { CheckResult } from './run';

/** How the PR checks read GitHub, so a test can stand in for it. */
export interface PrReads {
  readonly login: () => string;
  readonly repos: () => Promise<readonly string[]>;
  readonly sweep: (repo: string, login: string, everyTeammate: boolean) => Promise<Sweep>;
}

const GITHUB: PrReads = {
  login: operatorGithubLogin,
  repos: configuredRepoSlugs,
  sweep: (repo, login, everyTeammate) => sweepRepo({ repo, login, everyTeammate, prsOnly: true })
};

interface CardText {
  readonly title: string;
  readonly trigger: string;
  readonly detail: string;
  readonly reach: string;
  readonly prompt: string;
}

/** One kind of PR card: whose pull requests it reads (drafts never), why one is owed, and what its card says. */
interface Lane {
  readonly prefix: string;
  readonly mine: boolean;
  readonly owes: (pr: SweepPr) => string | null;
  readonly text: (repo: string, pr: SweepPr, reason: string) => CardText;
  /** What the source names besides the PR, so a push or a new comment raises a fresh card after one was started. */
  readonly moment: (pr: SweepPr) => string;
  readonly note: (owed: readonly number[], read: number) => string;
}

const newestOwed = (pr: SweepPr): Owed | undefined => [...pr.owed].sort((left, right) => left.at.localeCompare(right.at)).at(-1);

const list = (owed: readonly number[]): string => owed.map((number) => `#${number}`).join(', ');

const REVIEW_REASON: Partial<Record<ReviewState, string>> = {
  owed: 'not reviewed yet',
  're-review': 'pushed since your review'
};

const REVIEWS: Lane = {
  prefix: 'review',
  mine: false,
  owes: (pr) => {
    const newest = newestOwed(pr);
    return REVIEW_REASON[pr.review] ?? (pr.review !== 'pending' && newest ? `${newest.who} wrote to you` : null);
  },
  text: (repo, pr, reason) => ({
    title: `Review #${pr.number}: ${pr.title}`,
    trigger: `${reason} · by ${pr.author}`,
    detail: `${pr.author}'s pull request ${repo}#${pr.number} (${pr.url}) is waiting on your review.`,
    reach: 'Reviews it in a worktree and drafts your pending review on GitHub; submits nothing.',
    prompt: `/${pluginName()}:engineer review ${pr.number} --repo ${repo} --draft`
  }),
  moment: (pr) => `${pr.headOid.slice(0, 7)}:${newestOwed(pr)?.at ?? ''}`,
  note: (owed, read) =>
    owed.length
      ? `${countOf(owed.length, 'pull request')} to review: ${list(owed)}`
      : `nothing waiting on your review in ${countOf(read, 'open teammate pull request')}`
};

const REPLIES: Lane = {
  prefix: 'replies',
  mine: true,
  owes: (pr) => (pr.owed.length ? `${countOf(pr.owed.length, 'comment')} waiting on you` : null),
  text: (repo, pr, reason) => ({
    title: `Answer the review on #${pr.number}: ${pr.title}`,
    trigger: reason,
    detail: `Your pull request ${repo}#${pr.number} (${pr.url}) has review comments waiting on an answer.`,
    reach:
      'Merges the base in when the branch is behind, fixes what is right and commits it, and drafts the replies GitHub can hold as your pending review (the rest as text to paste); pushes and submits nothing.',
    prompt: `/${pluginName()}:engineer replies ${pr.number} --repo ${repo} --commit --draft`
  }),
  moment: (pr) => newestOwed(pr)?.at ?? '',
  note: (owed, read) =>
    owed.length
      ? `${countOf(owed.length, 'pull request')} of yours with comments to answer: ${list(owed)}`
      : `nothing waiting on you in your ${countOf(read, 'open pull request')}`
};

// Every card of one repo starts with this, so a repo GitHub didn't answer for keeps its cards.
const repoSource = (lane: Lane, repo: string): string => `${lane.prefix}:${repo}#`;

const cardOf = (lane: Lane, repo: string, pr: SweepPr, reason: string): ProposalInput => {
  const text = lane.text(repo, pr, reason);
  return {
    ...text,
    title: truncate(text.title, LIMITS.title),
    trigger: truncate(text.trigger, LIMITS.trigger),
    source: `${repoSource(lane, repo)}${pr.number}@${lane.moment(pr)}`,
    quote: '',
    estimate: '45m',
    due: '',
    folder: FOLDERS.HOME
  };
};

interface RepoRead {
  readonly repo: string;
  readonly cards: readonly ProposalInput[];
  readonly owed: readonly number[];
  readonly prs: number;
  readonly read: boolean;
}

const readRepo = async (reads: PrReads, lane: Lane, repo: string, login: string): Promise<RepoRead> => {
  const sweep = await reads.sweep(repo, login, !lane.mine).catch(() => null);
  if (sweep === null) {
    return { repo, cards: [], owed: [], prs: 0, read: false };
  }
  const prs = sweep.prs.filter((pr) => pr.mine === lane.mine && !pr.draft);
  const owed = prs.flatMap((pr) => {
    const reason = lane.owes(pr);
    return reason === null ? [] : [{ pr, reason }];
  });
  return {
    repo,
    cards: owed.map(({ pr, reason }) => cardOf(lane, repo, pr, reason)),
    owed: owed.map(({ pr }) => pr.number),
    prs: prs.length,
    read: true
  };
};

const checkLane = async (lane: Lane, reads: PrReads): Promise<CheckResult> => {
  const login = reads.login();
  if (!login) {
    return { note: 'needs your GitHub login on the "GitHub login:" line of USER.md', post: [], looked: false };
  }
  const repos = await reads.repos();
  if (!repos.length) {
    return { note: 'no GitHub repo is configured (AGENT_CODE_PATH, AGENT_GIT_REPOS)', post: [], looked: false };
  }
  const read = await Promise.all(repos.map((repo) => readRepo(reads, lane, repo, login)));
  const post = read.flatMap((repo) => repo.cards);
  if (!read.some((repo) => repo.read)) {
    return { note: "GitHub didn't answer; is the GitHub pack set up?", post, looked: false };
  }
  const unread = read.filter((repo) => !repo.read).map((repo) => repo.repo);
  const note = lane.note(
    read.flatMap((repo) => repo.owed),
    read.reduce((sum, repo) => sum + repo.prs, 0)
  );
  return {
    note: unread.length ? `${note}; couldn't read ${unread.join(', ')}` : note,
    post,
    looked: true,
    unread: unread.map((repo) => repoSource(lane, repo))
  };
};

/** A card for each teammate pull request, not a draft, waiting on the operator's review; Start runs the review. */
export const checkPrReviews = (reads: PrReads = GITHUB): Promise<CheckResult> => checkLane(REVIEWS, reads);

/** A card for each of the operator's pull requests, not a draft, with review comments to answer; Start answers them. */
export const checkPrReplies = (reads: PrReads = GITHUB): Promise<CheckResult> => checkLane(REPLIES, reads);
