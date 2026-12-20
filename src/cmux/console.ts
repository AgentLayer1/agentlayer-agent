import { redrawHome } from '@/adapters';
import { FOLDERS } from '@/config';
import { MESSAGE_CHOICES, type MessageChoice } from '@/messages/choices';
import { decideById } from '@/messages/command';
import { actOnJob, type JobVerb } from '@/responsibilities/command';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { ACTION_STATUS, recordActivity, type ActionResult, type ActionStatus } from '@/shared/activity';
import { agentDisplayName, agentEmoji } from '@/shared/agent-name';
import { env } from '@/shared/env';
import { flagOf } from '@/shared/utils';
import { callCmux } from './app';
import { claimConsole, releaseConsole } from './console-claim';
import { DISCUSS_REF, startTalk, TALK_TOPICS, type TalkTopic } from './talk';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WORKSPACE = /^--workspace=([A-Za-z0-9-]{1,64})$/;
const EXACT = '--exact';
// What the sidebar's buttons do to a job; retiring one stays with the responsibilities skill.
const CONSOLE_JOB_VERBS = ['run', 'pause', 'resume', 'clear'] as const satisfies readonly JobVerb[];
// How long the console waits for a tap before it closes itself.
const IDLE_MS = 3_000;

/** A line the console runs; anything else is refused, so no line ever reaches a shell. */
type ConsoleLine =
  | { readonly kind: 'messages'; readonly choice: MessageChoice; readonly id: string; readonly workspace?: string }
  | { readonly kind: 'responsibility'; readonly verb: (typeof CONSOLE_JOB_VERBS)[number]; readonly name: string }
  | { readonly kind: 'session'; readonly topic: TalkTopic; readonly ref: string; readonly workspace?: string }
  | { readonly kind: 'refused' };

const REFUSED: ConsoleLine = { kind: 'refused' };

// `messages decide <choice> <id> [--workspace=<id>]`, the workspace for Start alone.
const messagesLine = (rest: readonly string[]): ConsoleLine => {
  const [word, id, place, ...extra] = rest;
  const choice = MESSAGE_CHOICES.find((known) => known === word);
  const workspace = place === undefined ? null : (WORKSPACE.exec(place)?.[1] ?? undefined);
  if (
    !choice ||
    !id ||
    !ID.test(id) ||
    extra.length > 0 ||
    workspace === undefined ||
    (workspace !== null && choice !== 'start')
  ) {
    return REFUSED;
  }
  return { kind: 'messages', choice, id, ...(workspace ? { workspace } : {}) };
};

// `responsibility <run|pause|resume|clear> <name> [--exact]`: the name is always matched exactly.
const responsibilityLine = (verb: string | undefined, rest: readonly string[]): ConsoleLine => {
  const job = CONSOLE_JOB_VERBS.find((known) => known === verb);
  const [name, ...extra] = rest;
  const tail = extra.every((arg) => arg === EXACT) && extra.length <= 1;
  return job && name && NAME_PATTERN.test(name) && tail ? { kind: 'responsibility', verb: job, name } : REFUSED;
};

// `session <look|turn-on> <job> [--workspace=<id>]` or `session discuss <task:…|goal:…> [--workspace=<id>]`.
const sessionLine = (word: string | undefined, rest: readonly string[]): ConsoleLine => {
  const topic = TALK_TOPICS.find((known) => known === word);
  const [ref, place, ...extra] = rest;
  const workspace = place === undefined ? null : (WORKSPACE.exec(place)?.[1] ?? undefined);
  const known = topic === 'discuss' ? DISCUSS_REF.test(ref ?? '') : NAME_PATTERN.test(ref ?? '');
  return topic && ref && known && workspace !== undefined && extra.length === 0
    ? { kind: 'session', topic, ref, ...(workspace ? { workspace } : {}) }
    : REFUSED;
};

/** The console's grammar: the sidebar's actions and nothing else. */
export const parseLine = (line: string): ConsoleLine => {
  const [group, verb, ...rest] = line.trim().split(/\s+/);
  if (group === 'messages' && verb === 'decide') {
    return messagesLine(rest);
  }
  if (group === 'session') {
    return sessionLine(verb, rest);
  }
  return group === 'responsibility' ? responsibilityLine(verb, rest) : REFUSED;
};

// Escape sequences (arrows, function keys) and any other control byte a stray key leaves in the input.
const NOISE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~])?|[\x00-\x1f\x7f]/g;
// Every line the sidebar sends starts with one of these; whatever came before the first on the same line is a stray
// key. The first, since a job's own name may end in "responsibility".
const SENT = /messages decide |responsibility |session /;

/**
 * The whole lines in `buffer`, each cleaned of stray keys typed before the sidebar's line, and what's left of a line
 * still arriving. A line with no sidebar line in it is dropped.
 */
export const takeLines = (buffer: string): { lines: string[]; rest: string } => {
  const parts = buffer.split(/\r\n|\r|\n/);
  const rest = parts.pop() ?? '';
  const lines = parts.flatMap((part) => {
    const clean = part.replace(NOISE, '');
    const at = clean.search(SENT);
    return at === -1 ? [] : [clean.slice(at)];
  });
  return { lines, rest };
};

const MARK: Readonly<Record<ActionStatus, string>> = {
  [ACTION_STATUS.applied]: '\x1b[32m✓\x1b[0m',
  [ACTION_STATUS.requested]: '\x1b[34m↻\x1b[0m',
  [ACTION_STATUS.unchanged]: '\x1b[2m·\x1b[0m',
  [ACTION_STATUS.failed]: '\x1b[31m✗\x1b[0m'
};

const clockNow = (): string => new Date().toTimeString().slice(0, 5);

/** One tap's outcome as the console shows it: a mark, the time, and its line. */
export const shownLine = (result: ActionResult, at: string = clockNow()): string =>
  `${MARK[result.status]} ${at}  ${result.line}`;

/**
 * Runs one of the sidebar's lines the way the CLI would and records how it went; a line outside the console's grammar
 * is refused and recorded nowhere.
 */
export const actOnLine = async (line: string): Promise<ActionResult> => {
  const parsed = parseLine(line);
  if (parsed.kind === 'refused') {
    return { status: ACTION_STATUS.failed, line: "Refused: the console runs only the sidebar's buttons." };
  }
  const [verb, target] =
    parsed.kind === 'messages'
      ? [parsed.choice, parsed.id]
      : parsed.kind === 'session'
        ? [parsed.topic, parsed.ref]
        : [parsed.verb, parsed.name];
  // A throw (a deck that won't parse, a lock held too long) is that tap's failure, never the console's end.
  const result = await Promise.resolve()
    .then(() =>
      parsed.kind === 'messages'
        ? decideById(parsed.choice, parsed.id, parsed.workspace)
        : parsed.kind === 'session'
          ? startTalk(parsed.topic, parsed.ref, parsed.workspace)
          : actOnJob(parsed.verb, parsed.name)
    )
    .catch((error: unknown): ActionResult => ({
      status: ACTION_STATUS.failed,
      line: `Didn't work: ${error instanceof Error ? error.message : String(error)}`
    }));
  recordActivity({ verb, target, ...result });
  redrawHome(FOLDERS.HOME);
  return result;
};

const runLine = async (line: string): Promise<void> => {
  console.log(shownLine(await actOnLine(line)));
};

/**
 * `cmux console`: where the cmux sidebar's buttons run, so a tap never lands in a chat's prompt. It runs `--run`'s line
 * first, then each whole line the sidebar sends, one at a time; keys typed into it never echo and never reach a line, and
 * q, Esc or Ctrl+C close it. Opened by the sidebar, it also closes itself three seconds after its last line is done,
 * releasing its claim and its pane. Returns the exit code.
 */
export const runConsole = async (args: readonly string[]): Promise<number> => {
  const surfaceId = env('CMUX_SURFACE_ID');
  const workspaceId = env('CMUX_WORKSPACE_ID');
  const first = flagOf(args, 'run');
  // The sidebar opens the console in a pane of its own with its tap as `--run`; only that pane closes itself, never a
  // terminal the operator ran the console in by hand.
  const pane = first ? surfaceId : undefined;
  const closePane = () => {
    if (pane) {
      callCmux(['close-surface', '--surface', pane]);
    }
  };
  if (surfaceId && workspaceId) {
    const owner = claimConsole({ surfaceId, workspaceId });
    if (owner !== null) {
      // The claim only routes later taps: this one still runs here, so a race between two openings never loses it.
      if (first) {
        await runLine(first);
        closePane();
      } else {
        console.error(`This agent's console is already open (process ${owner}); its taps run there.`);
      }
      return 0;
    }
    redrawHome(FOLDERS.HOME);
  }
  // No redraw on the way out: the sidebar stops finding the console once cmux stops showing its pane, and closing that
  // pane first leaves the least time for a tap to reach a console that's going.
  const stop = (): never => {
    releaseConsole();
    closePane();
    process.exit(0);
  };
  ['SIGHUP', 'SIGINT', 'SIGTERM'].forEach((signal) => process.on(signal, stop));
  const arm = () => (pane ? setTimeout(stop, IDLE_MS) : undefined);
  const idle = { timer: arm(), pending: 0 };
  // One at a time, in order: a tap made while another runs waits its turn.
  const queue = { done: Promise.resolve(), buffer: '' };
  // The idle wait starts once the last line is done, so a line that takes a while is never cut short.
  const enqueue = (line: string) => {
    idle.pending += 1;
    clearTimeout(idle.timer);
    queue.done = queue.done
      .then(() => runLine(line))
      .finally(() => {
        idle.pending -= 1;
        if (idle.pending === 0) {
          idle.timer = arm();
        }
      });
  };
  console.log(
    `${agentEmoji()} ${agentDisplayName()} console · your sidebar taps show here · ${pane ? 'closes after 3 idle seconds · ' : ''}q to close`
  );
  if (first) {
    enqueue(first);
  }
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    if (chunk.includes('\x03') || chunk === '\x1b' || chunk === 'q' || chunk === 'Q') {
      stop();
    }
    const { lines, rest } = takeLines(queue.buffer + chunk);
    queue.buffer = rest;
    lines.forEach(enqueue);
  });
  process.stdin.on('end', () => void queue.done.then(stop));
  return new Promise<number>(() => undefined);
};
