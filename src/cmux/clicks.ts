import { redrawHome } from '@/adapters';
import { FOLDERS } from '@/config';
import { MESSAGE_CHOICES, type MessageChoice } from '@/messages/choices';
import { decideById } from '@/messages/command';
import { actOnJob, type JobVerb } from '@/responsibilities/command';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { ACTION_STATUS, recordActivity, type ActionResult } from '@/shared/activity';
import { DISCUSS_REF, startTalk, TALK_TOPICS, type TalkTopic } from './talk';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WORKSPACE = /^--workspace=([A-Za-z0-9-]{1,64})$/;
const EXACT = '--exact';
// What the sidebar's buttons do to a job; retiring one stays with the responsibilities skill.
const JOB_VERBS = ['run', 'pause', 'resume', 'clear'] as const satisfies readonly JobVerb[];

/** A click's line the sidebar's bridge runs; anything else is refused, so no line ever reaches a shell. */
type ClickLine =
  | { readonly kind: 'messages'; readonly choice: MessageChoice; readonly id: string; readonly workspace?: string }
  | { readonly kind: 'responsibility'; readonly verb: (typeof JOB_VERBS)[number]; readonly name: string }
  | { readonly kind: 'session'; readonly topic: TalkTopic; readonly ref: string; readonly workspace?: string }
  | { readonly kind: 'refused' };

const REFUSED: ClickLine = { kind: 'refused' };

// `messages decide <choice> <id> [--workspace=<id>]`, the workspace for Start alone.
const messagesLine = (rest: readonly string[]): ClickLine => {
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
const responsibilityLine = (verb: string | undefined, rest: readonly string[]): ClickLine => {
  const job = JOB_VERBS.find((known) => known === verb);
  const [name, ...extra] = rest;
  const tail = extra.every((arg) => arg === EXACT) && extra.length <= 1;
  return job && name && NAME_PATTERN.test(name) && tail ? { kind: 'responsibility', verb: job, name } : REFUSED;
};

// `session <look|turn-on> <job> [--workspace=<id>]` or `session discuss <task:…|goal:…> [--workspace=<id>]`.
const sessionLine = (word: string | undefined, rest: readonly string[]): ClickLine => {
  const topic = TALK_TOPICS.find((known) => known === word);
  const [ref, place, ...extra] = rest;
  const workspace = place === undefined ? null : (WORKSPACE.exec(place)?.[1] ?? undefined);
  const known = topic === 'discuss' ? DISCUSS_REF.test(ref ?? '') : NAME_PATTERN.test(ref ?? '');
  return topic && ref && known && workspace !== undefined && extra.length === 0
    ? { kind: 'session', topic, ref, ...(workspace ? { workspace } : {}) }
    : REFUSED;
};

/** The grammar of the sidebar's clicks: its buttons' actions and nothing else. */
export const parseLine = (line: string): ClickLine => {
  const [group, verb, ...rest] = line.trim().split(/\s+/);
  if (group === 'messages' && verb === 'decide') {
    return messagesLine(rest);
  }
  if (group === 'session') {
    return sessionLine(verb, rest);
  }
  return group === 'responsibility' ? responsibilityLine(verb, rest) : REFUSED;
};

/**
 * Runs one of the sidebar's lines the way the CLI would and records how it went; a line outside the grammar
 * is refused and recorded nowhere.
 */
export const actOnLine = async (line: string): Promise<ActionResult> => {
  const parsed = parseLine(line);
  if (parsed.kind === 'refused') {
    return { status: ACTION_STATUS.failed, line: "Refused: only the sidebar's buttons run here." };
  }
  const [verb, target] =
    parsed.kind === 'messages'
      ? [parsed.choice, parsed.id]
      : parsed.kind === 'session'
        ? [parsed.topic, parsed.ref]
        : [parsed.verb, parsed.name];
  // A throw (a deck that won't parse, a lock held too long) is that click's failure, never the bridge's end.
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
