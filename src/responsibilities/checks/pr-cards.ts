import { FOLDERS } from '@/config';
import { configuredRepoSlugs } from '@/github/reads';
import { sweepRepo, type Owed, type ReviewState, type Sweep, type SweepPr } from '@/github/sweep';
import { LIMITS, type ProposalInput } from '@/proposals/rules';
import { pluginName } from '@/shared/naming';
import { countOf } from '@/shared/utils';
import { operatorGithubLogin } from '@/status/collect';
import { truncate } from '@/status/format';
import type { CheckResult } from './run';

/** Whose pull requests a check reads, and whether it needs the checks failing on the operator's own. */
interface SweepScope {
  readonly mine: boolean;
  readonly checks: boolean;
}

/** How the PR checks read GitHub, so a test can stand in for it. */
export interface PrReads {
  readonly login: () => string;
  readonly repos: () => Promise<readonly string[]>;
  readonly sweep: (repo: string, login: string, scope: SweepScope) => Promise<Sweep>;
}

const GITHUB: PrReads = {
  login: operatorGithubLogin,
  repos: configuredRepoSlugs,
  sweep: (repo, login, { mine, checks }) =>
    sweepRepo({ repo, login, prs: mine ? 'mine' : 'theirs', everyTeammate: !mine, checks })
};

interface CardText {
  readonly title: string;
  readonly trigger: string;
  readonly detail: string;
  readonly reach: string;
  readonly prompt: string;
}

/** One kind of PR card: whose pull requests it reads (drafts never), why one is owed, and what its card says. */
interface Lane extends SweepScope {
  readonly prefix: string;
  readonly estimate: string;
  readonly owes: (pr: SweepPr) => string | null;
  readonly text: (repo: string, pr: SweepPr, reason: string) => CardText;
  /** What the source names besides the PR, so a push or a new comment raises a fresh card after one was started. */
  readonly moment: (pr: SweepPr) => string;
  readonly note: (owed: readonly number[], read: number) => string;
}

// Said since the operator last spoke on the PR. What they answered around or chose to leave raises no card, so answering
// one thread never re-keys a card on the older ones still open.
const newestUnheard = (pr: SweepPr): Owed | undefined =>
  pr.owed
    .filter((item) => item.at > pr.spokeAt)
    .reduce<Owed | undefined>((newest, item) => (newest && newest.at >= item.at ? newest : item), undefined);

const headOf = (pr: SweepPr): string => pr.headOid.slice(0, 7);

const list = (owed: readonly number[]): string => owed.map((number) => `#${number}`).join(', ');

const REVIEW_REASON: Partial<Record<ReviewState, string>> = {
  owed: 'not reviewed yet',
  're-review': 'pushed since your review'
};

const REVIEWS: Lane = {
  prefix: 'review',
  mine: false,
  checks: false,
  estimate: '45m',
  owes: (pr) => {
    const newest = newestUnheard(pr);
    return REVIEW_REASON[pr.review] ?? (pr.review !== 'pending' && newest ? `${newest.who} wrote to you` : null);
  },
  text: (repo, pr, reason) => ({
    title: `Review #${pr.number}: ${pr.title}`,
    trigger: `${reason} · by ${pr.author}`,
    detail: `${pr.author}'s pull request ${repo}#${pr.number} (${pr.url}) is waiting on your review.`,
    reach: 'Reviews it in a worktree and drafts your pending review on GitHub; submits nothing.',
    prompt: `/${pluginName()}:engineer review ${pr.number} --repo ${repo} --draft`
  }),
  // A review owed answers the threads too, so only a push re-keys it.
  moment: (pr) => `${headOf(pr)}:${REVIEW_REASON[pr.review] ? '' : (newestUnheard(pr)?.at ?? '')}`,
  note: (owed, read) =>
    owed.length
      ? `${countOf(owed.length, 'pull request')} to review: ${list(owed)}`
      : `nothing waiting on your review in ${countOf(read, 'open teammate pull request')}`
};

const REPLIES: Lane = {
  prefix: 'replies',
  mine: true,
  checks: false,
  estimate: '45m',
  owes: (pr) => (newestUnheard(pr) ? `${countOf(pr.owed.length, 'comment')} waiting on you` : null),
  text: (repo, pr, reason) => ({
    title: `Answer the review on #${pr.number}: ${pr.title}`,
    trigger: reason,
    detail: `Your pull request ${repo}#${pr.number} (${pr.url}) has review comments waiting on an answer.`,
    reach:
      'Merges the base in when the branch is behind, fixes what is right and commits it, drafts the replies GitHub can hold as your pending review (the rest as text to paste), and corrects the PR description when the fixes made it untrue; pushes and submits nothing.',
    prompt: `/${pluginName()}:engineer replies ${pr.number} --repo ${repo} --commit --draft --describe`
  }),
  moment: (pr) => newestUnheard(pr)?.at ?? '',
  note: (owed, read) =>
    owed.length
      ? `${countOf(owed.length, 'pull request')} of yours with comments to answer: ${list(owed)}`
      : `nothing waiting on you in your ${countOf(read, 'open pull request')}`
};

const failingNames = (pr: SweepPr): string => (pr.failingChecks ?? []).map(({ name }) => name).join(', ');

const CI: Lane = {
  prefix: 'ci',
  mine: true,
  checks: true,
  estimate: '30m',
  owes: (pr) => (pr.failingChecks?.length ? `${pr.failingChecks.length} failing: ${failingNames(pr)}` : null),
  text: (repo, pr, reason) => ({
    title: `CI failing on #${pr.number}: ${pr.title}`,
    trigger: reason,
    detail: `Your pull request ${repo}#${pr.number} has checks failing on its latest push.`,
    reach: 'Reads the failing logs and fixes the branch; pushes nothing without you.',
    prompt: `/${pluginName()}:engineer fix the failing CI on ${repo}#${pr.number} (${pr.url}). The checks failing are ${failingNames(pr)}. Read their logs, find the root cause, fix it on the PR's branch, and show me the fix before anything is pushed.`
  }),
  moment: headOf,
  note: (owed, read) =>
    owed.length
      ? `${countOf(owed.length, 'pull request')} of yours failing CI: ${list(owed)}`
      : `nothing failing CI in your ${countOf(read, 'open pull request')}`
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
    estimate: lane.estimate,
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
  const sweep = await reads.sweep(repo, login, lane).catch(() => null);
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
    // Checks GitHub wouldn't give are never read as passing: the repo's waiting cards stay.
    read: prs.every((pr) => pr.failingChecks !== null)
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

/** A card for each of the operator's pull requests, not a draft, whose checks fail; Start finds the cause and fixes it. */
export const checkCi = (reads: PrReads = GITHUB): Promise<CheckResult> => checkLane(CI, reads);
