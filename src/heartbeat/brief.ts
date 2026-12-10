import { FOLDERS } from '@/config';
import type { SweepCounts } from '@/github/sweep';
import type { ProposalInput } from '@/proposals/rules';
import { isoMs, nowISO } from '@/shared/date';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

/**
 * The tasks summary is rewritten by the look once it is this old, as sync's tasks-summary reference says.
 */
const SUMMARY_STALE_MS = 6 * 60 * 60 * 1000;

const FRONTMATTER = /^---\n[\s\S]*?\n---\n/;

/**
 * What the code knows before a look starts, so the look agent runs no shell to find it.
 */
interface LookFacts {
  now: Date;
  /** What `proposals list` prints: what's showing, with ids and each card's responsibility. */
  proposals: string;
  /** The sessions active in the last six hours, one line each, or why they couldn't be listed. */
  sessions: string;
  /** The cmux workspaces open now, across every agent. */
  workspaces: readonly string[];
  /** When the tasks summary was written, an ISO time; '' when TASKS.md holds none. */
  summaryWrittenAt: string;
  /** The home's own rules for proposals, relative to the home; '' when it has none. */
  extension: string;
  /** The closing line of the brain refresh that ran just before this look; '' when none did. */
  refreshed: string;
  /** The one tidy card the code picked from the brain audit, ready to propose; null when there is none. */
  tidy: ProposalInput | null;
  /** When the last full sync ran, an ISO time; '' when none ever did. */
  lastSync: string;
  /** Each repo the home watches with what waits on the operator there; null counts when it couldn't be swept. */
  github: readonly RepoWaiting[];
}

/**
 * One watched repo and the numbers its sweep found, never a title or a comment's text.
 */
export interface RepoWaiting {
  repo: string;
  counts: SweepCounts | null;
  /** The operator's own open PRs with a failing check, by number. */
  failingCi: readonly number[];
}

const COUNT_WORDS: readonly (readonly [keyof SweepCounts, string])[] = [
  ['replies', 'replies owed'],
  ['reviews', 'reviews asked'],
  ['reReviews', 're-reviews after a push'],
  ['pendingReviews', 'own reviews left pending'],
  ['drafted', 'replies drafted, not yet submitted'],
  ['conflicts', 'own PRs in conflict']
];

const waitingLine = ({ repo, counts, failingCi }: RepoWaiting): string => {
  if (!counts) {
    return `- ${repo}: couldn't be swept (no token for its owner, or no network); leave it`;
  }
  const waiting = [
    ...COUNT_WORDS.filter(([key]) => counts[key] > 0).map(([key, words]) => `${words} ${counts[key]}`),
    ...(failingCi.length ? [`own PRs failing CI ${failingCi.map((number) => `#${number}`).join(' ')}`] : [])
  ];
  return `- ${repo}: ${waiting.length ? waiting.join(', ') : 'nothing waiting'}`;
};

const pluginPath = (...parts: string[]): string => resolve(FOLDERS.ROOT, ...parts);

const summaryLine = (writtenAt: string, now: Date): string => {
  const how = `as ${pluginPath('skills', 'sync', 'references', 'tasks-summary.md')} describes, \`by the heartbeat\``;
  if (!writtenAt) {
    return `The tasks summary is missing: write it first, ${how}.`;
  }
  return now.getTime() - isoMs(writtenAt) >= SUMMARY_STALE_MS
    ? `The tasks summary was written ${writtenAt}, six or more hours ago: rewrite it first, ${how}.`
    : `The tasks summary was written ${writtenAt}: leave it.`;
};

const section = (title: string, body: string): string[] => [`### ${title}`, '', body.trim() || '(none)', ''];

/**
 * The look's brief: everything step 1 of the proposals skill gathers, gathered by the code.
 */
export const lookBrief = (facts: LookFacts): string =>
  [
    '## Your brief',
    '',
    `Now: ${nowISO(facts.now)}. Home: ${FOLDERS.HOME}. Plugin: ${FOLDERS.ROOT}.`,
    '',
    summaryLine(facts.summaryWrittenAt, facts.now),
    '',
    facts.lastSync ? `The last full sync ran ${facts.lastSync}.` : 'No full sync has run yet.',
    '',
    ...(facts.extension
      ? [`The operator's own rules for proposals are in ${facts.extension}: read it first; it wins where it disagrees.`, '']
      : []),
    ...section('Proposals now', facts.proposals),
    ...section('Sessions active in the last six hours', facts.sessions),
    ...section('Workspaces open now', facts.workspaces.map((title) => `- ${title}`).join('\n')),
    ...(facts.github.length ? section('Waiting on GitHub', facts.github.map(waitingLine).join('\n')) : []),
    ...(facts.refreshed ? section('The brain refresh that just ran', facts.refreshed) : []),
    ...(facts.tidy
      ? section('One thing to tidy', ['```json', JSON.stringify(facts.tidy, null, 2), '```'].join('\n'))
      : [])
  ].join('\n');

/**
 * The proposals skill's body, the look's method, without its frontmatter and with its links made absolute, since the
 * agent reads it as a message and not as a file.
 */
export const lookMethod = (): string =>
  readFileSync(pluginPath('skills', 'proposals', 'SKILL.md'), 'utf-8')
    .replace(FRONTMATTER, '')
    .replaceAll('](references/', `](${pluginPath('skills', 'proposals', 'references')}/`)
    .trim();

/**
 * The refresh agent's task: the sync skill's brain refresh, read from the skill itself.
 */
export const refreshTask = (): string =>
  [
    `Run the heartbeat's brain refresh. Read ${pluginPath('skills', 'sync', 'SKILL.md')}, then do what its "Brain refresh (\`brain\`)" section says and nothing else, reading each protocol step it names in the file it names.`,
    `Wherever the skill names CLAUDE_PLUGIN_ROOT, it is ${FOLDERS.ROOT}. The home is ${FOLDERS.HOME}.`,
    'You run unattended: nobody can answer a question. End with the section\'s one line, and nothing after it.'
  ].join('\n\n');

/**
 * The home's own rules for proposals, named relative to the home when the file is there.
 */
export const proposalsExtension = (): string => {
  const path = resolve(FOLDERS.SKILL_EXTENSIONS, 'proposals.md');
  return existsSync(path) ? relative(FOLDERS.HOME, path) : '';
};

/**
 * What a look reads that can change what it proposes. Two looks with the same inputs propose the same, so the second
 * is skipped.
 */
interface LookInputs {
  day: string;
  proposals: string[];
  tasks: string[];
  sessions: string[];
  /** The digest of what waits on GitHub, so a later check can reuse it without sweeping again. */
  github: string;
  tidy: string;
}

export const digestOf = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);

export const fingerprintOf = (inputs: LookInputs): string => digestOf(inputs);
