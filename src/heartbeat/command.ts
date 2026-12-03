import { LAUNCHERS, redrawHome } from '@/adapters';
import { FOLDERS, TIMEZONE } from '@/config';
import { configuredRepoSlugs, prChecks } from '@/github/reads';
import { sweepRepo, tally } from '@/github/sweep';
import { canScout, readPublic } from '@/notes/brief';
import { notesProblem, readNotes } from '@/notes/ledger';
import { DAILY_CAP, notesOn, roomToday } from '@/notes/rules';
import { proposalsText } from '@/proposals/command';
import { ledgerProblem, readProposalLedger } from '@/proposals/ledger';
import { roomFor, showingNow, TARGET } from '@/proposals/rules';
import { readCadence } from '@/shared/cadence';
import { todayDate } from '@/shared/date';
import { env } from '@/shared/env';
import { CLI_COMMAND } from '@/shared/naming';
import { syncRunning } from '@/shared/sync-lock';
import { flagOf } from '@/shared/utils';
import { buildWork } from '@/work/build';
import type { Work } from '@/work/model';
import { parseTasksSummary } from '@/work/summary';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { digestOf, fingerprintOf, lookBrief, lookMethod, proposalsExtension, refreshTask, type RepoWaiting } from './brief';
import { heartbeatProblem, readHeartbeat, writeHeartbeat } from './ledger';
import { DEFAULT_EVERY_MINUTES, lastRefreshed, parseEvery, refreshDue, released } from './rules';
import { pickTidy, readAudit } from './tidy';

const USAGE = [
  `Usage: ${CLI_COMMAND} heartbeat <command>`,
  `  status [--json]                            Who the heartbeat is, the brain's last refresh, and the room for proposals and notes`,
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
const status = (args: readonly string[]): number => {
  const problem = heartbeatProblem() || ledgerProblem();
  if (problem) {
    console.error(problem);
    return 1;
  }
  const beat = readHeartbeat();
  const now = new Date();
  const proposals = readProposalLedger();
  const notes = readNotes();
  const cadence = readCadence();
  const refreshedAt = lastRefreshed(cadence.sync, cadence['brain-refresh']);
  const view = {
    heartbeat: beat,
    timezone: TIMEZONE,
    refreshedAt,
    // A sync or refresh running in another session is doing the refresh's work already.
    refreshDue: refreshDue(refreshedAt, now) && !syncRunning(now.getTime()),
    proposals: { target: TARGET, room: roomFor(proposals, now), showing: showingNow(proposals, now).length },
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
    `${view.proposals.showing} of ${view.proposals.target} proposals showing`,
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

const SESSIONS_SCRIPT = resolve(FOLDERS.ROOT, 'skills', 'attention', 'scripts', 'list_sessions.ts');

// The look leaves out work a session already has, so it gets the sessions of the last six hours, one line each.
const recentSessions = async (): Promise<string> => {
  const listed = Bun.spawn([process.execPath, SESSIONS_SCRIPT, '--hours', '6', '--brief'], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 30_000
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(listed.stdout).text(),
    new Response(listed.stderr).text(),
    listed.exited
  ]);
  return exitCode === 0
    ? stdout
    : `The session list didn't load (${stderr.trim() || `exit ${exitCode}`}); keep every candidate.`;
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

// The PR's number when a check on it fails; a PR whose checks can't be read (none ran, no access) isn't counted.
const failingCiIn = (repo: string, number: number): Promise<number[]> =>
  prChecks(repo, number).then(
    ({ checks }) => (checks.some(({ bucket }) => bucket === 'fail') ? [number] : []),
    () => []
  );

// A repo the home can't sweep (no GitHub pack, no token for its owner, no network) is left out of the fingerprint.
const sweptIn = (repo: string): Promise<Swept> =>
  sweepRepo({ repo }).then(
    async (sweep) => {
      const own = sweep.prs.filter(({ mine }) => mine);
      const failingCi = (await Promise.all(own.map(({ number }) => failingCiIn(repo, number)))).flat();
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
    proposals: [...showingNow(ledger, now).map(({ id }) => id), `room:${roomFor(ledger, now)}`],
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
