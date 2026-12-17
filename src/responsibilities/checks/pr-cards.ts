import { FOLDERS } from '@/config';
import { endedPrs, type EndedPr } from '@/github/ended';
import { configuredRepoSlugs } from '@/github/reads';
import { sweepRepo, type Owed, type Sweep, type SweepPr } from '@/github/sweep';
import { LIMITS, type ProposalInput } from '@/proposals/rules';
import { isoMs } from '@/shared/date';
import { SecretUnreadable } from '@/shared/env';
import { pluginName } from '@/shared/naming';
import { countOf } from '@/shared/utils';
import { operatorGithubLogin } from '@/status/collect';
import { truncate } from '@/status/format';
import type { CheckResult } from './run';
import { savedReviews, type SavedReview } from './saved-reviews';

/** Whose pull requests a check reads, and whether it needs the checks failing on the operator's own. */
interface SweepScope {
  readonly mine: boolean;
  readonly checks: boolean;
}

/** What the PR checks read, GitHub and the home's saved reviews, so a test can stand in for it. */
export interface PrReads {
  readonly login: () => string;
  readonly repos: () => Promise<readonly string[]>;
  readonly sweep: (repo: string, login: string, scope: SweepScope) => Promise<Sweep>;
  readonly ended: (repo: string) => Promise<readonly EndedPr[]>;
  readonly saved: () => readonly SavedReview[];
}

const LIVE: PrReads = {
  login: operatorGithubLogin,
  repos: configuredRepoSlugs,
  sweep: (repo, login, { mine, checks }) =>
    sweepRepo({ repo, login, prs: mine ? 'mine' : 'theirs', everyTeammate: !mine, checks }),
  ended: endedPrs,
  saved: savedReviews
};

interface PrCard {
  /** What its source names besides the PR: when this changes, a fresh card is raised. */
  readonly moment: string;
  readonly newsAt?: string;
  readonly title: string;
  readonly trigger: string;
  readonly detail: string;
  readonly reach: string;
  readonly prompt: string;
  readonly estimate: string;
}

/** One kind of PR card: whose pull requests it reads (drafts never), and the card one is owed, null when none. */
interface Lane extends SweepScope {
  readonly prefix: string;
  readonly card: (repo: string, pr: SweepPr, saved: readonly SavedReview[]) => PrCard | null;
  readonly note: (owed: readonly number[], read: number) => string;
}

// Said since the operator last spoke on the PR, and since `heardAt`. What they answered around or chose to leave raises
// no card, so answering one thread never re-keys a card on the older ones still open.
const newestUnheard = (pr: SweepPr, heardAt = 0): Owed | undefined =>
  pr.owed
    .filter((item) => item.at > pr.spokeAt && isoMs(item.at) > heardAt)
    .reduce<Owed | undefined>((newest, item) => (newest && newest.at >= item.at ? newest : item), undefined);

// By instant: GitHub's stamps end in Z, a report's in an offset.
const latest = (...stamps: readonly string[]): string =>
  stamps.reduce((newest, stamp) => (isoMs(stamp) > isoMs(newest) ? stamp : newest), '');

const list = (owed: readonly number[]): string => owed.map((number) => `#${number}`).join(', ');

const reviewReason = ({ review, requestedAt }: SweepPr): string => {
  if (review === 'owed') {
    return 'not reviewed yet';
  }
  return requestedAt ? 'asked for your review again' : 'pushed since your review';
};

// The home's newest review of the PR's newest work, written since any review now requested was asked for.
const writtenReview = (pr: SweepPr, saved: readonly SavedReview[]): SavedReview | undefined =>
  saved
    .filter(({ mode }) => mode !== 'reply')
    .filter(({ pr: number, head }) => number === pr.number && pr.workHeads.some((oid) => oid.startsWith(head)))
    .filter(({ at }) => isoMs(at) > isoMs(pr.requestedAt))
    .toSorted((left, right) => isoMs(left.at) - isoMs(right.at))
    .at(-1);

// Whether that review still has to reach GitHub: they haven't spoken on the PR since it, where a first review takes more
// than a comment, and it says something, if only to an author still waiting on a review.
const isUnsent = ({ review, spokeAt }: SweepPr, written: SavedReview): boolean =>
  (review === 'owed' || isoMs(written.at) > isoMs(spokeAt)) &&
  (!written.clean || review === 'owed' || review === 're-review');

const REVIEWS: Lane = {
  prefix: 'review',
  mine: false,
  checks: false,
  card: (repo, pr, saved) => {
    if (pr.review === 'pending') {
      return null;
    }
    const command = `/${pluginName()}:engineer review ${pr.number} --repo ${repo}`;
    const which = `${pr.author}'s pull request ${repo}#${pr.number} (${pr.url})`;
    const work = pr.workHeads[0].slice(0, 7);
    const written = writtenReview(pr, saved);
    const due = pr.review !== 'none' && !written;
    // A card for the work answers the threads too, so only a push re-keys it. A message, a request or a finished review
    // since a dismissal brings it back.
    const newsAt = latest(newestUnheard(pr)?.at ?? '', pr.requestedAt, written?.at ?? '');
    if (written && isUnsent(pr, written)) {
      return {
        moment: `${work}:unsent`,
        newsAt,
        title: `Put your review of #${pr.number} on GitHub: ${pr.title}`,
        trigger: `written, never sent · by ${pr.author}`,
        detail: `The review of ${which} is saved here, but nothing of it is on GitHub, so ${pr.author} can't see it.`,
        reach: 'Drafts the saved review as your pending review, less what was fixed or answered since; submits nothing.',
        prompt: `${command} --catch-up --draft`,
        estimate: '5m'
      };
    }
    if (due && pr.review === 'catch-up') {
      return {
        moment: `${work}:catch-up`,
        newsAt,
        title: `New code on #${pr.number} since you approved: ${pr.title}`,
        trigger: `pushed since you approved · by ${pr.author}`,
        detail: `${which} got new commits after your approval, which still stands.`,
        reach: 'Reads only the new commits and drafts anything worth saying as your pending review; submits nothing.',
        prompt: `${command} --catch-up --draft`,
        estimate: '15m'
      };
    }
    if (due) {
      return {
        moment: `${work}:`,
        newsAt,
        title: `Review #${pr.number}: ${pr.title}`,
        trigger: `${reviewReason(pr)} · by ${pr.author}`,
        detail: `${which} is waiting on your review.`,
        reach: 'Reviews it in a worktree and drafts your pending review on GitHub; submits nothing.',
        prompt: `${command} --draft`,
        estimate: '45m'
      };
    }
    const newest = newestUnheard(pr, isoMs(written?.at ?? ''));
    return newest
      ? {
          moment: `${work}:${newest.at}`,
          newsAt: newest.at,
          title: `Answer ${newest.who} on #${pr.number}: ${pr.title}`,
          trigger: `${newest.who} wrote to you`,
          detail: `${which} has a message waiting on your answer, and no new code to review.`,
          reach: 'Checks what they said against the code and drafts your reply as a pending review; submits nothing.',
          prompt: `${command} --catch-up --draft`,
          estimate: '10m'
        }
      : null;
  },
  note: (owed, read) =>
    owed.length
      ? `${countOf(owed.length, 'teammate pull request')} waiting on you: ${list(owed)}`
      : `nothing waiting on you in ${countOf(read, 'open teammate pull request')}`
};

const REPLIES: Lane = {
  prefix: 'replies',
  mine: true,
  checks: false,
  card: (repo, pr, saved) => {
    const newest = newestUnheard(pr);
    if (!newest) {
      return null;
    }
    const command = `/${pluginName()}:engineer replies ${pr.number} --repo ${repo}`;
    // Replies the home already wrote for the newest comment, that haven't reached GitHub since: sending them is the job.
    const written = saved.find(
      ({ mode, pr: number, head, at, clean }) =>
        mode === 'reply' &&
        number === pr.number &&
        pr.workHeads.some((oid) => oid.startsWith(head)) &&
        !clean &&
        isoMs(at) > isoMs(newest.at) &&
        isoMs(at) > isoMs(pr.spokeAt)
    );
    if (written) {
      return {
        moment: `${newest.at}:unsent`,
        newsAt: newest.at,
        title: `Post your saved replies on #${pr.number}: ${pr.title}`,
        trigger: 'answered here, never posted',
        detail: `The replies for your pull request ${repo}#${pr.number} (${pr.url}) are written and saved here, but none reached GitHub.`,
        reach: 'Drafts the saved replies as your pending review and gives the rest as text to paste; runs nothing again, submits nothing.',
        prompt: `${command} --draft`,
        estimate: '5m'
      };
    }
    return {
      moment: newest.at,
      newsAt: newest.at,
      title: `Answer the review on #${pr.number}: ${pr.title}`,
      trigger: `${countOf(pr.owed.length, 'comment')} waiting on you`,
      detail: `Your pull request ${repo}#${pr.number} (${pr.url}) has review comments waiting on an answer.`,
      reach:
        'Merges the base in when the branch is behind, fixes what is right and commits it, drafts the replies GitHub can hold as your pending review (the rest as text to paste), and corrects the PR description when the fixes made it untrue; pushes and submits nothing.',
      prompt: `${command} --commit --draft --describe`,
      estimate: '45m'
    };
  },
  note: (owed, read) =>
    owed.length
      ? `${countOf(owed.length, 'pull request')} of yours with comments to answer: ${list(owed)}`
      : `nothing waiting on you in your ${countOf(read, 'open pull request')}`
};

const CI: Lane = {
  prefix: 'ci',
  mine: true,
  checks: true,
  card: (repo, pr) => {
    const failing = (pr.failingChecks ?? []).map(({ name }) => name);
    const names = failing.join(', ');
    return failing.length
      ? {
          moment: pr.headOid.slice(0, 7),
          title: `CI failing on #${pr.number}: ${pr.title}`,
          trigger: `${failing.length} failing: ${names}`,
          detail: `Your pull request ${repo}#${pr.number} has checks failing on its latest push.`,
          reach: 'Reads the failing logs and fixes the branch; pushes nothing without you.',
          prompt: `/${pluginName()}:engineer fix the failing CI on ${repo}#${pr.number} (${pr.url}). The checks failing are ${names}. Read their logs, find the root cause, fix it on the PR's branch, and show me the fix before anything is pushed.`,
          estimate: '30m'
        }
      : null;
  },
  note: (owed, read) =>
    owed.length
      ? `${countOf(owed.length, 'pull request')} of yours failing CI: ${list(owed)}`
      : `nothing failing CI in your ${countOf(read, 'open pull request')}`
};

// Every card of one repo starts with this, so a repo GitHub didn't answer for keeps its cards.
const repoSource = (lane: Lane, repo: string): string => `${lane.prefix}:${repo}#`;

// GitHub holds one pending review per person, so an unsent one on an older head refuses every new draft until it goes.
const draftNote = (pr: SweepPr, prompt: string): string =>
  pr.staleDraftAt && prompt.includes('--draft')
    ? ` Your unsent pending review from ${pr.staleDraftAt.slice(5, 10)} blocks the draft: submit or discard it at ${pr.url}/files first.`
    : '';

const proposalOf = (lane: Lane, repo: string, pr: SweepPr, { moment, ...card }: PrCard): ProposalInput => ({
  ...card,
  detail: `${card.detail}${draftNote(pr, card.prompt)}`,
  title: truncate(card.title, LIMITS.title),
  trigger: truncate(card.trigger, LIMITS.trigger),
  source: `${repoSource(lane, repo)}${pr.number}@${moment}`,
  quote: '',
  due: '',
  folder: FOLDERS.HOME
});

interface RepoRead {
  readonly repo: string;
  readonly cards: readonly ProposalInput[];
  readonly owed: readonly number[];
  readonly prs: number;
  readonly read: boolean;
  /** Why a token kept in the secret store couldn't be read for this repo. */
  readonly unreadable?: string;
}

const readRepo = async (
  reads: PrReads,
  lane: Lane,
  repo: string,
  login: string,
  saved: readonly SavedReview[]
): Promise<RepoRead> => {
  // A token kept in the secret store that can't be read says so; any other failure reads as GitHub not answering.
  const sweep = await reads
    .sweep(repo, login, lane)
    .catch((err: unknown) => (err instanceof SecretUnreadable ? err.message : null));
  if (typeof sweep === 'string' || sweep === null) {
    return { repo, cards: [], owed: [], prs: 0, read: false, ...(sweep ? { unreadable: sweep } : {}) };
  }
  const prs = sweep.prs.filter((pr) => pr.mine === lane.mine && !pr.draft);
  const owed = prs.flatMap((pr) => {
    const card = lane.card(repo, pr, saved);
    return card ? [{ pr, card }] : [];
  });
  return {
    repo,
    cards: owed.map(({ pr, card }) => proposalOf(lane, repo, pr, card)),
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
  const repos = [...new Set(await reads.repos())];
  if (!repos.length) {
    return { note: 'no GitHub repo is configured (AGENT_CODE_PATH, AGENT_GIT_REPOS)', post: [], looked: false };
  }
  const saved = lane.checks ? [] : reads.saved();
  const [read, ended] = await Promise.all([
    Promise.all(repos.map((repo) => readRepo(reads, lane, repo, login, saved))),
    // Clearing what ended is a courtesy to other cards, so a read that errors leaves them and doesn't fail the check.
    Promise.all(repos.map((repo) => reads.ended(repo).catch(() => [])))
  ]);
  const post = read.flatMap((repo) => repo.cards);
  if (!read.some((repo) => repo.read)) {
    const unreadable = read.find((repo) => repo.unreadable)?.unreadable;
    return { note: unreadable ?? "GitHub didn't answer; is the GitHub pack set up?", post, looked: false };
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
    unread: unread.map((repo) => repoSource(lane, repo)),
    ended: ended.flat()
  };
};

/** A card for each teammate pull request, not a draft, waiting on the operator: a review, a look at new code, an answer. */
export const checkPrReviews = (reads: PrReads = LIVE): Promise<CheckResult> => checkLane(REVIEWS, reads);

/** A card for each of the operator's pull requests, not a draft, with review comments to answer; Start answers them. */
export const checkPrReplies = (reads: PrReads = LIVE): Promise<CheckResult> => checkLane(REPLIES, reads);

/** A card for each of the operator's pull requests, not a draft, whose checks fail; Start finds the cause and fixes it. */
export const checkCi = (reads: PrReads = LIVE): Promise<CheckResult> => checkLane(CI, reads);
