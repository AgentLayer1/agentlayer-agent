import { LAUNCHERS, redrawHome } from '@/adapters';
import { FILES, FOLDERS, TIMEZONE } from '@/config';
import { canScout, readPublic } from '@/notes/brief';
import { notesProblem, readNotes } from '@/notes/ledger';
import { DAILY_CAP, notesOn, roomToday } from '@/notes/rules';
import { ledgerProblem, readProposalLedger, updateProposals } from '@/proposals/ledger';
import { showingNow, swapProposals, type ProposalInput } from '@/proposals/rules';
import { readCadence } from '@/shared/cadence';
import { env } from '@/shared/env';
import { CLI_COMMAND, pluginName } from '@/shared/naming';
import { flagOf } from '@/shared/utils';
import { existsSync } from 'node:fs';
import { refreshTask } from './brief';
import { checkEvent, emitEvent, newEventId, type EventValue } from './inbox';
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
  `  brief --kind=refresh                       The whole task of the agent a brain refresh runs in, as JSON`,
  `  emit <kind> [--job=<name>] [--data key=value ...]   Put an event in the heartbeat's inbox`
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
  console.log(`This session is the heartbeat now: it wakes every ${minutes} minutes to run the home's responsibilities.${from}${warm}`);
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

// The refresh agent's prompt is written here, whole, so no model chooses a word of the task it runs.
const brief = (args: readonly string[]): number => {
  if (flagOf(args, 'kind') !== 'refresh') {
    console.error(USAGE);
    return 1;
  }
  console.log(JSON.stringify({ kind: 'refresh', prompt: refreshTask() }));
  return 0;
};

// Each says why an event can't go in now, or null; the first that answers refuses it.
const EMIT_GATES: readonly (() => string | null)[] = [
  () => (existsSync(FILES.LAYOUT) ? null : `This home's state is on the old layout; run /${pluginName()}:upgrade first.`)
];

interface EmitArgs {
  readonly kind?: string;
  readonly job?: string;
  readonly data: Readonly<Record<string, EventValue>>;
  readonly inData: boolean;
  readonly problem?: string;
}

const pairInto = (parsed: EmitArgs, pair: string): EmitArgs => {
  const at = pair.indexOf('=');
  return at > 0 ? { ...parsed, data: { ...parsed.data, [pair.slice(0, at)]: pair.slice(at + 1) } } : { ...parsed, problem: `--data takes key=value, not "${pair}"` };
};

const parseEmit = (args: readonly string[]): EmitArgs =>
  args.reduce<EmitArgs>(
    (parsed, arg) => {
      if (parsed.problem) {
        return parsed;
      }
      if (arg === '--data') {
        return { ...parsed, inData: true };
      }
      if (arg.startsWith('--data=')) {
        return pairInto({ ...parsed, inData: true }, arg.slice('--data='.length));
      }
      if (arg.startsWith('--job=')) {
        return { ...parsed, job: arg.slice('--job='.length), inData: false };
      }
      if (arg.startsWith('--')) {
        return { ...parsed, problem: `unknown flag ${arg}` };
      }
      if (parsed.inData) {
        return pairInto(parsed, arg);
      }
      return parsed.kind === undefined ? { ...parsed, kind: arg } : { ...parsed, problem: `one kind only, not "${arg}" as well` };
    },
    { data: {}, inData: false }
  );

const refuseEmit = (why: string): number => {
  console.error(`${why}\n${USAGE}`);
  return 1;
};

const emit = (args: readonly string[]): number => {
  const refused = EMIT_GATES.map((gate) => gate()).find((reason) => reason !== null);
  if (refused) {
    console.error(refused);
    return 1;
  }
  const parsed = parseEmit(args);
  if (parsed.problem) {
    return refuseEmit(parsed.problem);
  }
  const checked = checkEvent({
    v: 1,
    id: newEventId('cli'),
    kind: parsed.kind,
    source: 'cli',
    at: new Date().toISOString(),
    ...(parsed.job !== undefined ? { job: parsed.job } : {}),
    ...(Object.keys(parsed.data).length ? { data: parsed.data } : {})
  });
  if (!checked.ok) {
    return refuseEmit(checked.problem);
  }
  emitEvent(checked.event);
  console.log(`Queued ${checked.event.kind} as ${checked.event.id}; the heartbeat takes it at its next tick.`);
  return 0;
};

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
  const sync = syncCard(readCadence().sync ?? '', now);
  const result = updateProposals((ledger) => {
    const tidy = pickTidy(ledger.proposals, readAudit);
    const stale = sync
      ? []
      : ledger.proposals
          .filter((proposal) => proposal.responsibility === 'brain' && proposal.source === 'sync' && proposal.state === 'waiting')
          .map(({ id }) => ({ id, reason: 'a sync has run since' }));
    const swapped = swapProposals(ledger, [sync, tidy].filter((card): card is ProposalInput => card !== null), stale, now, 'brain');
    return { next: swapped.added.length || swapped.retired.length ? swapped.ledger : ledger, result: swapped };
  });
  if (result.added.length || result.retired.length) {
    publish();
  }
  console.log(JSON.stringify({ added: result.added.map(({ title }) => title), retired: result.retired.map(({ title }) => title) }));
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
  if (command === 'cards') {
    return brainCards();
  }
  if (command === 'emit') {
    return emit(args);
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
