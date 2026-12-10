import { LAUNCHERS, redrawHome } from '@/adapters';
import { FOLDERS, TIMEZONE } from '@/config';
import { configuredRepoSlugs } from '@/github/reads';
import { sweepRepo, tally } from '@/github/sweep';
import { canScout, readPublic } from '@/notes/brief';
import { notesProblem, readNotes } from '@/notes/ledger';
import { DAILY_CAP, notesOn, roomToday } from '@/notes/rules';
import { proposalsText } from '@/proposals/command';
import { ledgerProblem, readProposalLedger, writeProposalLedger } from '@/proposals/ledger';
import { showingNow, swapProposals, type ProposalInput } from '@/proposals/rules';
import { recentSessions } from '@/sessions/recent';
import { readCadence } from '@/shared/cadence';
import { todayDate } from '@/shared/date';
import { env } from '@/shared/env';
import { CLI_COMMAND, pluginName } from '@/shared/naming';
import { flagOf } from '@/shared/utils';
import { buildWork } from '@/work/build';
import type { Work } from '@/work/model';
import { parseTasksSummary } from '@/work/summary';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { digestOf, fingerprintOf, lookBrief, lookMethod, proposalsExtension, refreshTask, type RepoWaiting } from './brief';
import { heartbeatProblem, readHeartbeat, writeHeartbeat } from './ledger';
import { refreshNow } from './refresh';
import { DEFAULT_EVERY_MINUTES, parseEvery, released } from './rules';
import { pickTidy, readAudit } from './tidy';

const USAGE = [
  `Usage: ${CLI_COMMAND} heartbeat <command>`,
  `  status [--json]                            Who the heartbeat is, the brain's last refresh and why one is due, and the proposals showing and the room for notes`,
  `  cards                                      Add the brain's own proposals (a stale full sync, the audit's tidy-up), after a refresh`,
  `  bind --owner=<token> [--every=<duration>]  Make that session the heartbeat (every 55m unless set)`,
  `  release --owner=<token>                    End that session's heartbeat, if it still holds it`,
  `  off                                        No heartbeat`,
  `  brief --kind=look|refresh [--workspaces=<json list>] [--refreshed=<line>] [--github=<digest>]`,
  `                                             The whole task of the agent a look or a brain refresh runs in, as JSON;`,
  `                                             --github reuses an earlier look's GitHub digest instead of sweeping`
].join('\n');

const publish = (): void => redrawHome(FOLDERS.HOME);

const scoutable = (): boolean => {
  const known = readPublic();
  return known !== null && canScout(known.facts);
};

// An unreadable record fails the status, so the heartbeat's tick skips and keeps its clock instead of seeing none.
const status = async (args: readonly string[]): Promise<number> => {
  const problem = heartbeatProblem() || ledgerProblem();
  if (problem) {
    console.error(problem);
    return 1;
  }
  const beat = readHeartbeat();
  const now = new Date();
  const proposals = readProposalLedger();
  const notes = readNotes();
  const { refreshedAt, why: refreshWhy } = await refreshNow(now);
  const view = {
    heartbeat: beat,
    timezone: TIMEZONE,
    refreshedAt,
    refreshDue: refreshWhy !== '',
    refreshWhy,
    proposals: { showing: showingNow(proposals, now).length },
    notes: {
      cap: DAILY_CAP,
      today: notesOn(notes, now).length,
      room: notesProblem() ? 0 : roomToday(notes, now),
      // Off until the operator approves the public brief, which turns it on (configure-skills' notes walk).
      scout: env('AGENT_NOTES_SCOUT') === 'true',
      // Whether knowledge/public.md gives the web scout something to search with; without it only home lenses run.
      web: scoutable()
    }
  };
  if (args.includes('--json')) {
    console.log(JSON.stringify(view));
    return 0;
  }
  const facts = [
    beat ? `Heartbeat every ${beat.everyMinutes}m` : 'No heartbeat',
    `${view.proposals.showing} proposals showing`,
    view.notes.scout ? `${view.notes.today} of ${view.notes.cap} notes today` : 'scouting off',
    refreshedAt ? `brain refreshed ${refreshedAt}` : 'brain never refreshed'
  ];
  console.log(facts.join(' · '));
  return 0;
};

const bind = (args: readonly string[]): number => {
  const owner = flagOf(args, 'owner');
  const every = flagOf(args, 'every');
  const minutes = every ? parseEvery(every) : DEFAULT_EVERY_MINUTES;
  if (!owner || minutes instanceof Error) {
    console.error(minutes instanceof Error ? minutes.message : USAGE);
    return 1;
  }
  const before = readHeartbeat();
  const places = LAUNCHERS.map((launcher) => launcher.locate(process.env)).filter((place) => place !== null);
  writeHeartbeat({ owner, places, everyMinutes: minutes });
  publish();
  const from =
    before && before.owner !== owner
      ? ' It replaced an earlier heartbeat; if that session is still open, it stops at its next tick.'
      : '';
  const warm = minutes > 60 ? ' Over an hour apart, each wake pays to load the context again.' : '';
  console.log(`This session is the heartbeat now: it looks for proposals every ${minutes} minutes.${from}${warm}`);
  return 0;
};

const release = (args: readonly string[]): number => {
  const owner = flagOf(args, 'owner');
  if (!owner) {
    console.error(USAGE);
    return 1;
  }
  const before = readHeartbeat();
  const after = released(before, owner);
  if (after !== before) {
    writeHeartbeat(after);
    publish();
  }
  return 0;
};

const workspacesOf = (args: readonly string[]): string[] => {
  try {
    const list: unknown = JSON.parse(flagOf(args, 'workspaces') ?? '[]');
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
};

const summaryWrittenAt = (): string => {
  const path = resolve(FOLDERS.PROJECTS, 'TASKS.md');
  return existsSync(path) ? (parseTasksSummary(readFileSync(path, 'utf-8'))?.writtenAt ?? '') : '';
};

// The configured code repos, then each project's issues repo: the default sweep reads only the first.
const watchedRepos = async (work: Work): Promise<string[]> => [
  ...new Set([...(await configuredRepoSlugs()), ...work.projects.map(({ issuesRepo }) => issuesRepo).filter(Boolean)])
];

interface Swept extends RepoWaiting {
  /** One line per PR and issue that moves the fingerprint when its state does. */
  lines: string[];
}

// A repo the home can't sweep (no GitHub pack, no token for its owner, no network) is left out of the fingerprint.
const sweptIn = (repo: string): Promise<Swept> =>
  sweepRepo({ repo }).then(
    (sweep) => {
      const failingCi = sweep.prs.filter(({ failingChecks }) => failingChecks.length > 0).map(({ number }) => number);
      return {
        repo,
        counts: tally(sweep),
        failingCi,
        lines: [
          ...sweep.prs.map((pr) => `${repo}#${pr.number}:${pr.review}:${pr.mergeable}:${pr.owed.length}`),
          ...sweep.issues.map((issue) => `${repo}#${issue.number}:${issue.owed.length}`),
          ...failingCi.map((number) => `${repo}#${number}:ci-failing`)
        ]
      };
    },
    () => ({ repo, counts: null, failingCi: [], lines: [] })
  );

// The agent's prompt is written here, whole, so no model chooses a word of the task a heartbeat agent runs. A look's
// answer also carries the fingerprint of what it reads, which the heartbeat compares with the last look's, and the
// digest of its GitHub part: the check after a look passes it back, since a look never changes GitHub.
const brief = async (args: readonly string[]): Promise<number> => {
  const kind = flagOf(args, 'kind');
  if (kind === 'refresh') {
    console.log(JSON.stringify({ kind, prompt: refreshTask() }));
    return 0;
  }
  if (kind !== 'look') {
    console.error(USAGE);
    return 1;
  }
  const problem = ledgerProblem();
  if (problem) {
    console.error(problem);
    return 1;
  }
  const now = new Date();
  const ledger = readProposalLedger();
  const work = buildWork();
  const tidy = pickTidy(ledger.proposals, readAudit);
  const reused = flagOf(args, 'github');
  const [sessions, swept] = await Promise.all([
    recentSessions(),
    reused === undefined ? watchedRepos(work).then((repos) => Promise.all(repos.map(sweptIn))) : []
  ]);
  const github = reused ?? digestOf(swept.flatMap(({ lines }) => lines));
  const facts = {
    now,
    proposals: proposalsText(ledger, now),
    sessions,
    workspaces: workspacesOf(args),
    summaryWrittenAt: summaryWrittenAt(),
    extension: proposalsExtension(),
    refreshed: flagOf(args, 'refreshed') ?? '',
    tidy,
    lastSync: readCadence().sync ?? '',
    github: swept
  };
  const fingerprint = fingerprintOf({
    day: todayDate(now),
    proposals: showingNow(ledger, now).map(({ id }) => id),
    tasks: work.tasks.map((task) => `${task.id}:${task.status}:${task.priority}:${task.due}:${task.updated}`),
    sessions: sessions.split('\n').map((line) => line.split(' ')[0] ?? '').filter(Boolean),
    github,
    tidy: tidy?.source ?? ''
  });
  console.log(JSON.stringify({ kind, prompt: `${lookMethod()}\n\n${lookBrief(facts)}`, fingerprint, github }));
  return 0;
};

/**
 * `heartbeat …`: the CLI over the session that keeps the home's work coming. Returns the process exit code.
 */
const SYNC_OVERDUE_DAYS = 3;

/** The card for a full sync gone stale: its interviews, goals and briefings wait for the operator, which a refresh doesn't do. */
export const syncCard = (lastSync: string, now: Date): ProposalInput | null => {
  const days = lastSync ? Math.floor((now.getTime() - Date.parse(lastSync)) / 86_400_000) : Infinity;
  if (days < SYNC_OVERDUE_DAYS) {
    return null;
  }
  return {
    source: 'sync',
    title: 'Run the full sync',
    trigger: lastSync ? `The last full sync ran ${days} days ago` : 'No full sync has run yet',
    quote: '',
    detail: 'Runs the sync: the interviews, goals and briefings waiting for you, then the dashboards.',
    reach: 'Writes the brain, the dashboards and reports; sends nothing.',
    estimate: '15m',
    due: '',
    folder: FOLDERS.HOME,
    prompt: `Run /${pluginName()}:sync end to end, then stop and show me what needs me.`
  };
};

/**
 * The brain's own cards, after a refresh: a full sync gone stale and the one tidy-up the brain audit picks. Written by
 * code under the \`brain\` badge, and the sync card retired once a sync has run.
 */
const brainCards = (): number => {
  const problem = ledgerProblem();
  if (problem) {
    console.error(problem);
    return 1;
  }
  const now = new Date();
  const ledger = readProposalLedger();
  const sync = syncCard(readCadence().sync ?? '', now);
  const tidy = pickTidy(ledger.proposals, readAudit);
  const stale = sync
    ? []
    : ledger.proposals
        .filter((proposal) => proposal.responsibility === 'brain' && proposal.source === 'sync' && proposal.state === 'waiting')
        .map(({ id }) => ({ id, reason: 'a sync has run since' }));
  const result = swapProposals(ledger, [sync, tidy].filter((card): card is ProposalInput => card !== null), stale, now, 'brain');
  if (result.added.length || result.retired.length) {
    writeProposalLedger(result.ledger);
    publish();
  }
  console.log(JSON.stringify({ added: result.added.map(({ title }) => title), retired: result.retired.map(({ title }) => title) }));
  return 0;
};

export const runHeartbeatCommand = (command: string | undefined, args: readonly string[]): number | Promise<number> => {
  if (command === 'status') {
    return status(args);
  }
  if (command === 'bind') {
    return bind(args);
  }
  if (command === 'release') {
    return release(args);
  }
  if (command === 'brief') {
    return brief(args);
  }
  if (command === 'cards') {
    return brainCards();
  }
  if (command === 'off') {
    readHeartbeat();
    writeHeartbeat(null);
    publish();
    console.log('No heartbeat now.');
    return 0;
  }
  console.error(USAGE);
  return 1;
};
