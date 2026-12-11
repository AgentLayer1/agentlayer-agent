import { ALERT_ADAPTERS, LAUNCHERS, redrawHome } from '@/adapters';
import { FILES, FOLDERS } from '@/config';
import { nowISO } from '@/shared/date';
import { CLI_COMMAND } from '@/shared/naming';
import { flagOf } from '@/shared/utils';
import { existsSync } from 'node:fs';
import { checkEvent, emitEvent, newEventId, type EventValue } from './inbox';
import { readHeartbeat, writeHeartbeat } from './ledger';
import { DEFAULT_EVERY_MINUTES, parseEvery, released } from './rules';
import { oldLayout, parseSeen, tick, viewNow } from './tick';
import { HEALTH, healthOf, readView, type HeartbeatView } from './view';

const USAGE = [
  `Usage: ${CLI_COMMAND} heartbeat <command>`,
  `  tick                                       One heartbeat: decide, start what may start, write the book and the view; a runner pipes what it saw on stdin`,
  `  status [--json]                            The heartbeat's view, built now: its health, the runner, what runs and waits, what comes next`,
  `  bind --owner=<token> [--every=<duration>]  Make that session the heartbeat (every 55m unless set)`,
  `  release --owner=<token>                    End that session's heartbeat, if it still holds it`,
  `  off                                        No heartbeat`,
  `  emit <kind> [--job=<name>] [--data key=value ...]   Put an event in the heartbeat's inbox`
].join('\n');

const publish = (): void => redrawHome(FOLDERS.HOME);

const clock = (iso: string): string => nowISO(new Date(iso)).slice(11, 16);

const statusLines = (view: HeartbeatView, now: Date): string[] => [
  `Heartbeat: ${healthOf(view.tickedAt ? view : null, now)}${view.tickedAt ? ` · last tick ${clock(view.tickedAt)}` : ''}`,
  view.runner ? `Runner: ${view.runner.title} · beat ${clock(view.runner.beatAt)}` : 'Runner: none',
  ...view.running.map((run) => `Running: ${run.job} since ${clock(run.startedAt)} (${run.trigger})`),
  ...(view.waiting.length ? [`Waiting for a runner: ${view.waiting.join(', ')}`] : []),
  ...(view.next.length ? [`Next: ${view.next.map((item) => `${item.job} ${clock(item.at)}`).join(' · ')}`] : []),
  `Today: ${view.today.runs} of ${view.today.cap} runs · ${view.today.notes.sent} of ${view.today.notes.cap} notes${view.today.refreshedAt ? ` · brain refreshed ${nowISO(new Date(view.today.refreshedAt)).slice(0, 16).replace('T', ' ')}` : ''}`
];

const status = async (args: readonly string[]): Promise<number> => {
  const now = new Date();
  const view = await viewNow(now, readView()?.tickedAt ?? '');
  console.log(args.includes('--json') ? JSON.stringify(view) : statusLines(view, now).join('\n'));
  return 0;
};

const runTick = async (): Promise<number> => {
  const raw = process.stdin.isTTY ? '' : await Bun.stdin.text();
  const seen = parseSeen(raw);
  if (raw.trim() && !seen) {
    console.error('What the runner saw on stdin is not a Seen: { token, agents, attached?, ended?, worktrees? }.');
    return 1;
  }
  try {
    console.log(JSON.stringify(await tick(seen ?? undefined, { alerts: ALERT_ADAPTERS, redraw: redrawHome })));
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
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

// Each says why an event can't go in now, or null; the first that answers refuses it.
const EMIT_GATES: readonly (() => string | null)[] = [
  () => (existsSync(FILES.LAYOUT) ? null : oldLayout()),
  () => {
    const health = healthOf(readView(), new Date());
    return health === HEALTH.off || health === HEALTH.stopped ? 'No heartbeat is running; start one with /heartbeat, or add the cron line.' : null;
  }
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
  if (command === 'tick') {
    return runTick();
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
