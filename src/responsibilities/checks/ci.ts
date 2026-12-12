import { FOLDERS } from '@/config';
import { configuredRepoSlugs, prChecks, prListArgs, runGh, type PrChecks } from '@/github/reads';
import { LIMITS, type ProposalInput } from '@/proposals/rules';
import { pluginName } from '@/shared/naming';
import { operatorGithubLogin } from '@/status/collect';
import type { CheckResult } from './run';

/** One of the operator's open pull requests, as `gh pr list` returns it. */
export interface OwnPr {
  readonly number: number;
  readonly title: string;
  readonly url: string;
}

/** How the check reads GitHub, so a test can stand in for it. */
export interface CiReads {
  readonly login: () => string;
  readonly repos: () => Promise<readonly string[]>;
  readonly openPrs: (repo: string, login: string) => Promise<readonly OwnPr[]>;
  readonly checks: (repo: string, number: number) => Promise<PrChecks>;
}

const isPr = (value: unknown): value is OwnPr =>
  typeof value === 'object' &&
  value !== null &&
  typeof Reflect.get(value, 'number') === 'number' &&
  typeof Reflect.get(value, 'title') === 'string' &&
  typeof Reflect.get(value, 'url') === 'string';

const GITHUB: CiReads = {
  login: operatorGithubLogin,
  repos: configuredRepoSlugs,
  openPrs: async (repo, login) => {
    const listed: unknown = JSON.parse(await runGh(repo, prListArgs(repo, { author: login, state: 'open', limit: 20 })));
    return Array.isArray(listed) ? listed.filter(isPr) : [];
  },
  checks: prChecks
};

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

const ciCard = (repo: string, pr: OwnPr, failing: readonly string[]): ProposalInput => ({
  source: `ci:${repo}#${pr.number}`,
  title: clip(`CI failing on #${pr.number}: ${pr.title}`, LIMITS.title),
  trigger: clip(`${failing.length} failing: ${failing.join(', ')}`, LIMITS.trigger),
  quote: '',
  detail: `Your pull request ${repo}#${pr.number} has checks failing on its latest push.`,
  reach: 'Reads the failing logs and fixes the branch; pushes nothing without you.',
  estimate: '30m',
  due: '',
  folder: FOLDERS.HOME,
  prompt: `/${pluginName()}:engineer fix the failing CI on ${repo}#${pr.number} (${pr.url}). The checks failing are ${failing.join(', ')}. Read their logs, find the root cause, fix it on the PR's branch, and show me the fix before anything is pushed.`
});

interface RepoRead {
  readonly cards: readonly ProposalInput[];
  readonly open: number;
  readonly read: boolean;
}

// `gh pr checks` fails this way on a PR with no checks at all, which has none failing; any other failure is a read that
// didn't happen.
const NO_CHECKS = /no checks reported/i;

const failingOn = async (reads: CiReads, repo: string, pr: OwnPr): Promise<readonly string[] | null> =>
  reads.checks(repo, pr.number).then(
    ({ checks }) => checks.filter(({ bucket }) => bucket === 'fail').map(({ name }) => name),
    (error: unknown) => (NO_CHECKS.test(String(error)) ? [] : null)
  );

const readRepo = async (reads: CiReads, repo: string, login: string): Promise<RepoRead> => {
  const prs = await reads.openPrs(repo, login).catch(() => null);
  if (prs === null) {
    return { cards: [], open: 0, read: false };
  }
  const failing = await Promise.all(prs.map(async (pr) => ({ pr, names: await failingOn(reads, repo, pr) })));
  return {
    cards: failing.flatMap(({ pr, names }) => (names?.length ? [ciCard(repo, pr, names)] : [])),
    open: prs.length,
    read: failing.every(({ names }) => names !== null)
  };
};

/**
 * A card for each of the operator's open pull requests whose checks fail, across every configured repo; a PR that
 * passes again, closes or merges retires its card. A repo GitHub wouldn't answer for keeps what waits.
 */
export const checkCi = async (reads: CiReads = GITHUB): Promise<CheckResult> => {
  const login = reads.login();
  if (!login) {
    return { line: 'quiet: needs your GitHub login on the "GitHub login:" line of USER.md', post: [], keep: 'all' };
  }
  const repos = await reads.repos();
  if (!repos.length) {
    return { line: 'quiet: no GitHub repo is configured (AGENT_CODE_PATH, AGENT_GIT_REPOS)', post: [], keep: 'all' };
  }
  const read = await Promise.all(repos.map((repo) => readRepo(reads, repo, login)));
  const post = read.flatMap((repo) => repo.cards);
  const keep = read.every((repo) => repo.read) ? [] : 'all';
  if (!read.some((repo) => repo.read)) {
    return { line: "quiet: GitHub didn't answer; is the GitHub pack set up?", post, keep };
  }
  const open = read.reduce((sum, repo) => sum + repo.open, 0);
  return post.length
    ? { line: `changed: ${post.length} of your ${open} open pull requests fail CI`, post, keep }
    : { line: `quiet: ${open ? `all ${open} of your open pull requests pass CI` : 'none of your pull requests are open'}`, post, keep };
};
