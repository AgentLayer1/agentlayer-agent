import { ALERT_ADAPTERS } from '@/workstations/registry';
import { redrawHome } from '@/workstations/sidebar/feed';
import { FILES, FOLDERS } from '@/config';
import { nowISO } from '@/shared/date';
import { CLI_COMMAND } from '@/shared/naming';
import { flagOf } from '@/shared/utils';
import { HOSTS } from '@/hosts/registry';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { checkEvent, emitEvent, newEventId, type EventValue } from './inbox';
import { oldLayout, parseSeen, tick, turnOff, viewNow } from './tick';
import { DEFAULT_EVERY_MINUTES, HEALTH, healthOf, parseEvery } from '../../mods/heartbeat/contract';
import { readView, type HeartbeatView } from './view';
import { heartbeatWords } from './words';

const USAGE = [
  `Usage: ${CLI_COMMAND} heartbeat <command>`,
  `  tick [--checks]                            One heartbeat: decide, start what may start, write the book and the view; a runner pipes what it saw on stdin, and --checks says no model will ever run here`,
  `  run --engine=codex [--every=55m] [--id=ID]  Be this home's runner here, its jobs' AI work on Codex, until Ctrl-C; --id starts the runner's token, for what started it to know its own`,
  `  off                                        Say the ticks stop on purpose, for whatever ticked with no runner`,
  `  status [--json]                            The heartbeat's view, built now: its health, the runner, what runs and waits, what comes next`,
  `  emit <kind> [--job=<name>] [--data key=value ...]   Put an event in the heartbeat's inbox`
].join('\n');

const clock = (iso: string): string => nowISO(new Date(iso)).slice(11, 16);

const statusLines = (view: HeartbeatView, now: Date): string[] => [
  `Heartbeat: ${healthOf(view, now)}${view.tickedAt ? ` · last tick ${clock(view.tickedAt)}` : ''}`,
  view.runner ? `Runner: ${view.runner.title} · beat ${clock(view.runner.beatAt)}` : 'Runner: none',
  ...view.running.map((run) => `Running: ${run.job} since ${clock(run.startedAt)} (${run.trigger})`),
  ...(view.waiting.length ? [`Waiting: ${view.waiting.join(', ')}`] : []),
  ...(view.next.length ? [`Next: ${view.next.map((item) => `${item.job} ${clock(item.at)}`).join(' · ')}`] : []),
  `Today: ${view.today.runs} of ${view.today.cap} runs · ${view.today.notes.sent} of ${view.today.notes.cap} notes${view.today.refreshedAt ? ` · brain refreshed ${nowISO(new Date(view.today.refreshedAt)).slice(0, 16).replace('T', ' ')}` : ''}`
];

const status = async (args: readonly string[]): Promise<number> => {
  const now = new Date();
  const view = await viewNow(now);
  console.log(args.includes('--json') ? JSON.stringify(view) : statusLines(view, now).join('\n'));
  return 0;
};

const orSay = async (work: () => Promise<void>): Promise<number> => {
  try {
    await work();
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
};

const runTick = async (args: readonly string[]): Promise<number> => {
  const raw = process.stdin.isTTY ? '' : await Bun.stdin.text();
  const seen = parseSeen(raw);
  if (raw.trim() && !seen) {
    console.error('What the runner saw on stdin is not a Seen: { token, agents, attached?, ended?, folders?, off? }.');
    return 1;
  }
  const deps = { alerts: ALERT_ADAPTERS, redraw: redrawHome };
  return orSay(async () => {
    console.log(JSON.stringify(await tick(seen ?? undefined, deps, new Date(), args.includes('--checks'))));
  });
};

// Each says why an event can't go in now, or null; the first that answers refuses it.
const EMIT_GATES: readonly (() => string | null)[] = [
  () => (existsSync(FILES.LAYOUT) ? null : oldLayout()),
  () => {
    const health = healthOf(readView(), new Date());
    return health === HEALTH.off || health === HEALTH.stopped ? `No heartbeat is running: ${heartbeatWords().start}, or add the cron line.` : null;
  }
];

/** Why no event can go in the inbox now (an old-layout home, or no heartbeat ticking), or null when one can. */
export const emitRefusal = (): string | null => EMIT_GATES.map((gate) => gate()).find((reason) => reason !== null) ?? null;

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

/**
 * Raises a data-less event from plugin code when a heartbeat ticks to take it, so none waits unread; whether it went in.
 */
export const raiseEvent = (kind: string, source: string): boolean => {
  if (emitRefusal()) {
    return false;
  }
  emitEvent({ v: 1, id: newEventId(source), kind, source, at: new Date().toISOString() });
  return true;
};

const refuseEmit = (why: string): number => {
  console.error(`${why}\n${USAGE}`);
  return 1;
};

const emit = (args: readonly string[]): number => {
  const refused = emitRefusal();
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

const RUNNER_ID = /^[\w-]{1,64}$/;

const run = async (args: readonly string[]): Promise<number> => {
  const [engine, every, id = randomUUID()] = ['engine', 'every', 'id'].map((name) => flagOf(args, name));
  const host = HOSTS.find((each) => each.engine && each.name === engine);
  const minutes = every === undefined ? DEFAULT_EVERY_MINUTES : parseEvery(every);
  const problem = !existsSync(FILES.LAYOUT)
    ? oldLayout()
    : !host
      ? `--engine takes ${HOSTS.flatMap((each) => (each.engine ? [each.name] : [])).join(' or ')}.`
      : !host.usedBy(FOLDERS.HOME)
        ? `This agent isn't set up for ${host.title} yet. ${host.setup}.`
      : typeof minutes === 'string'
        ? minutes
        : RUNNER_ID.test(id)
          ? null
          : '--id takes letters, digits, - and _.';
  if (problem !== null || !host || typeof minutes === 'string') {
    console.error(problem);
    return 1;
  }
  const { runHere } = await import('./runner/run');
  return runHere({ host, id, every: minutes });
};

/**
 * `heartbeat …`: the CLI that keeps the home's work coming. Returns the process exit code.
 */
export const runHeartbeatCommand = (command: string | undefined, args: readonly string[]): number | Promise<number> => {
  if (command === 'status') {
    return status(args);
  }
  if (command === 'tick') {
    return runTick(args);
  }
  if (command === 'run') {
    return run(args);
  }
  if (command === 'off') {
    return orSay(() => turnOff(redrawHome));
  }
  if (command === 'emit') {
    return emit(args);
  }
  console.error(USAGE);
  return 1;
};
