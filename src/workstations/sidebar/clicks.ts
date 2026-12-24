import { realpathSync, statSync } from 'node:fs';
import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MESSAGE_CHOICES, type MessageChoice } from '@/messages/choices';
import type { JobVerb } from '@/responsibilities/command';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { isRecord } from '@/shared/json-block';
import { DISCUSS_REF, TALK_TOPICS, type TalkTopic } from './talk';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const FILE_URL = /^file:\/\/\/\S+$/;
// The most messages one item holds; a click naming more is no button's.
const IDS_MAX = 20;
const EXACT = '--exact';
// What the sidebar's buttons do to a job; retiring one stays with the responsibilities skill.
const JOB_VERBS = ['run', 'pause', 'resume', 'clear'] as const satisfies readonly JobVerb[];

/** A click's line the sidebar's bridge runs; anything else is refused, so no line ever reaches a shell. */
export type ClickLine =
  | { readonly kind: 'messages'; readonly choice: MessageChoice; readonly ids: readonly string[]; readonly workspace?: string }
  | { readonly kind: 'responsibility'; readonly verb: (typeof JOB_VERBS)[number]; readonly name: string }
  | { readonly kind: 'session'; readonly topic: TalkTopic; readonly ref: string; readonly workspace?: string }
  | { readonly kind: 'open'; readonly href: string; readonly workspace?: string }
  | { readonly kind: 'refused' };

const REFUSED: ClickLine = { kind: 'refused' };

// `messages decide <choice> <id>…`: every message the item showed.
const messagesLine = (rest: readonly string[]): ClickLine => {
  const [word, ...ids] = rest;
  const choice = MESSAGE_CHOICES.find((known) => known === word);
  const known = ids.length > 0 && ids.length <= IDS_MAX && ids.every((id) => ID.test(id));
  return choice && known ? { kind: 'messages', choice, ids } : REFUSED;
};

// `responsibility <run|pause|resume|clear> <name> [--exact]`: the name is always matched exactly.
const responsibilityLine = (verb: string | undefined, rest: readonly string[]): ClickLine => {
  const job = JOB_VERBS.find((known) => known === verb);
  const [name, ...extra] = rest;
  const tail = extra.every((arg) => arg === EXACT) && extra.length <= 1;
  return job && name && NAME_PATTERN.test(name) && tail ? { kind: 'responsibility', verb: job, name } : REFUSED;
};

// `session <look|turn-on> <job>` or `session discuss <task:…|goal:…>`.
const sessionLine = (word: string | undefined, rest: readonly string[]): ClickLine => {
  const topic = TALK_TOPICS.find((known) => known === word);
  const [ref, ...extra] = rest;
  const known = topic === 'discuss' ? DISCUSS_REF.test(ref ?? '') : NAME_PATTERN.test(ref ?? '');
  return topic && ref && known && extra.length === 0 ? { kind: 'session', topic, ref } : REFUSED;
};

export const parseLine = (line: string): ClickLine => {
  const [group, verb, ...rest] = line.trim().split(/\s+/);
  if (group === 'messages' && verb === 'decide') {
    return messagesLine(rest);
  }
  if (group === 'session') {
    return sessionLine(verb, rest);
  }
  if (group === 'open') {
    return verb && FILE_URL.test(verb) && rest.length === 0 ? { kind: 'open', href: verb } : REFUSED;
  }
  return group === 'responsibility' ? responsibilityLine(verb, rest) : REFUSED;
};

const opensInWorkspace = (click: ClickLine): click is Extract<ClickLine, { kind: 'messages' | 'session' | 'open' }> =>
  (click.kind === 'messages' && click.choice === 'start') || click.kind === 'session' || click.kind === 'open';

/** The path of `href` when it is the home's folder or one of its projects' in the sidebar's data; null otherwise. */
export const folderIn = (href: string, data: unknown): string | null => {
  const projects = isRecord(data) && Array.isArray(data.projects) ? data.projects.filter(isRecord) : [];
  const folders = [isRecord(data) ? data.folder : undefined, ...projects.map((project) => project.folder)];
  return folders.includes(href) ? fileURLToPath(href) : null;
};

/** The path of `href` when it names a file inside `home`, links followed, so none leads out of it; null otherwise. */
export const fileIn = (href: string, home: string): string | null => {
  try {
    const path = realpathSync(fileURLToPath(href));
    return path.startsWith(realpathSync(home) + sep) && statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
};

/** A click that opens a session or a file opens in the home's workspace, asked only then. */
export const placed = (click: ClickLine, workspace: () => string | null): ClickLine => {
  if (!opensInWorkspace(click)) {
    return click;
  }
  const id = workspace();
  return id ? { ...click, workspace: id } : click;
};
