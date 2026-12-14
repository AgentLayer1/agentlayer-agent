import { FOLDERS } from '@/config';
import { configuredRepoSlugs } from '@/github/reads';
import { sweepRepo, type Sweep, type SweepPr } from '@/github/sweep';
import { LIMITS, type ProposalInput } from '@/proposals/rules';
import { pluginName } from '@/shared/naming';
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
  sweep: (repo, login, everyTeammate) => sweepRepo({ repo, login, everyTeammate })
};

/** One kind of PR card: whose pull requests it reads (drafts never), why one is owed, and the card that says so. */
interface Lane {
  readonly prefix: string;
  readonly mine: boolean;
  readonly owes: (pr: SweepPr) => string | null;
  readonly card: (repo: string, pr: SweepPr, reason: string) => Omit<ProposalInput, 'source' | 'quote' | 'due'>;
  /** What the source names besides the PR, so a push or a new comment raises a fresh card after one was started. */
  readonly moment: (pr: SweepPr) => string;
  readonly note: (owed: readonly number[], read: number) => string;
}

const newestOwed = (pr: SweepPr): string =>
  pr.owed
    .map(({ at }) => at)
    .sort()
    .at(-1) ?? '';

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

const list = (owed: readonly number[]): string => owed.map((number) => `#${number}`).join(', ');

const REVIEWS: Lane = {
  prefix: 'review',
  mine: false,
  owes: (pr) =>
    pr.review === 'owed'
      ? 'not reviewed yet'
      : pr.review === 're-review'
        ? 'pushed since your review'
        : pr.review !== 'pending' && pr.owed.length > 0
          ? `${pr.author} answered you`
          : null,
  card: (repo, pr, reason) => ({
    title: `Review #${pr.number}: ${pr.title}`,
    trigger: `${reason} · by ${pr.author}`,
    detail: `${pr.author}'s pull request ${repo}#${pr.number} (${pr.url}) is waiting on your review.`,
    reach: 'Reviews it in a worktree and drafts your pending review on GitHub; submits nothing.',
    estimate: '45m',
    prompt: `/${pluginName()}:engineer review ${pr.number} --repo ${repo} --draft`
  }),
  moment: (pr) => `${pr.headOid.slice(0, 7)}:${newestOwed(pr)}`,
  note: (owed, read) =>
    owed.length
      ? `${plural(owed.length, 'pull request')} to review: ${list(owed)}`
      : `nothing waiting on your review in ${plural(read, 'open teammate pull request')}`
};

const REPLIES: Lane = {
  prefix: 'replies',
  mine: true,
  owes: (pr) => (pr.owed.length ? `${plural(pr.owed.length, 'thread')} waiting on you` : null),
  card: (repo, pr, reason) => ({
    title: `Answer the review on #${pr.number}: ${pr.title}`,
    trigger: reason,
    detail: `Your pull request ${repo}#${pr.number} (${pr.url}) has review comments waiting on an answer.`,
    reach:
      'Fixes what is right and commits it, and drafts every reply as your pending review; pushes and submits nothing.',
    estimate: '45m',
    prompt: `/${pluginName()}:engineer replies ${pr.number} --repo ${repo} --commit --draft`
  }),
  moment: newestOwed,
  note: (owed, read) =>
    owed.length
      ? `${plural(owed.length, 'pull request')} of yours with comments to answer: ${list(owed)}`
      : `nothing waiting on you in your ${plural(read, 'open pull request')}`
};

interface RepoRead {
  readonly repo: string;
  readonly cards: readonly { readonly number: number; readonly card: ProposalInput }[];
  readonly prs: number;
  readonly read: boolean;
}

const readRepo = async (reads: PrReads, lane: Lane, repo: string, login: string): Promise<RepoRead> => {
  const sweep = await reads.sweep(repo, login, !lane.mine).catch(() => null);
  if (sweep === null) {
    return { repo, cards: [], prs: 0, read: false };
  }
  const prs = sweep.prs.filter((pr) => pr.mine === lane.mine && !pr.draft);
  const cards = prs.flatMap((pr) => {
    const reason = lane.owes(pr);
    return reason === null
      ? []
      : [
          {
            number: pr.number,
            card: {
              ...lane.card(repo, pr, reason),
              source: `${lane.prefix}:${repo}#${pr.number}@${lane.moment(pr)}`,
              quote: '',
              due: '',
              folder: FOLDERS.HOME
            }
          }
        ];
  });
  return { repo, cards, prs: prs.length, read: true };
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
  const owed = read.flatMap((repo) => repo.cards);
  const post = owed.map(({ card }) => ({
    ...card,
    title: truncate(card.title, LIMITS.title),
    trigger: truncate(card.trigger, LIMITS.trigger)
  }));
  if (!read.some((repo) => repo.read)) {
    return { note: "GitHub didn't answer; is the GitHub pack set up?", post, looked: false };
  }
  return {
    note: lane.note(
      owed.map(({ number }) => number),
      read.reduce((sum, repo) => sum + repo.prs, 0)
    ),
    post,
    looked: true,
    unread: read.filter((repo) => !repo.read).map((repo) => `${lane.prefix}:${repo.repo}#`)
  };
};

/** A card for each teammate pull request, not a draft, waiting on the operator's review; Start runs the review. */
export const checkPrReviews = (reads: PrReads = GITHUB): Promise<CheckResult> => checkLane(REVIEWS, reads);

/** A card for each of the operator's pull requests, not a draft, with review comments to answer; Start answers them. */
export const checkPrReplies = (reads: PrReads = GITHUB): Promise<CheckResult> => checkLane(REPLIES, reads);
