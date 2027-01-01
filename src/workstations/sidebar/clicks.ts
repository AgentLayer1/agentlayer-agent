import { realpathSync, statSync } from 'node:fs';
import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MESSAGE_CHOICES, type MessageChoice } from '@/messages/choices';
import type { JobVerb } from '@/responsibilities/command';
import { ANSWER_MAX, type Reply } from '@/proposals/question';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { isRecord } from '@/shared/json-block';
import { DISCUSS_REF, TALK_TOPICS, type TalkTopic } from './talk';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const FILE_URL = /^file:\/\/\/\S+$/;
// What the sidebar's buttons do to a job; retiring one stays with the responsibilities skill.
const JOB_VERBS = ['run', 'pause', 'resume', 'clear'] as const satisfies readonly JobVerb[];

/** A click's line as the sidebar's page sends it; anything else is refused, so no line ever reaches a shell. */
export type ClickLine =
  | { readonly kind: 'messages'; readonly choice: MessageChoice; readonly ids: readonly string[] }
  | { readonly kind: 'answer'; readonly id: string; readonly reply: Reply }
  | { readonly kind: 'responsibility'; readonly verb: (typeof JOB_VERBS)[number]; readonly name: string }
  | { readonly kind: 'session'; readonly topic: TalkTopic; readonly ref: string }
  | { readonly kind: 'open'; readonly href: string }
  | { readonly kind: 'refused' };

const REFUSED: ClickLine = { kind: 'refused' };

// `messages decide <choice> <id>…`: every message the item showed.
const messagesLine = (rest: readonly string[]): ClickLine => {
  const [word, ...ids] = rest;
  const choice = MESSAGE_CHOICES.find((known) => known === word);
  return choice && ids.length > 0 && ids.every((id) => ID.test(id)) ? { kind: 'messages', choice, ids } : REFUSED;
};

// The operator's own words, percent-encoded into the one word of the line they may take.
const WORDS = /^text:([\w.!~*'()%-]+)$/;

const wordsIn = (word: string): string => {
  try {
    // Control characters have no place in an answer, and one could read as more than text where it is later shown.
    return decodeURIComponent(WORDS.exec(word)?.[1] ?? '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  } catch {
    return '';
  }
};

// `messages answer <id> <1-9>` or `messages answer <id> text:<encoded words>`.
const answerLine = ([id, word = '', ...extra]: readonly string[]): ClickLine => {
  if (!id || !ID.test(id) || extra.length > 0) {
    return REFUSED;
  }
  const text = wordsIn(word);
  return /^[1-9]$/.test(word)
    ? { kind: 'answer', id, reply: { pick: Number(word) } }
    : text && text.length <= ANSWER_MAX
      ? { kind: 'answer', id, reply: { text } }
      : REFUSED;
};

// `responsibility <run|pause|resume|clear> <name>`: the name is always matched exactly.
const responsibilityLine = (verb: string | undefined, rest: readonly string[]): ClickLine => {
  const job = JOB_VERBS.find((known) => known === verb);
  const [name, ...extra] = rest;
  return job && name && NAME_PATTERN.test(name) && extra.length === 0 ? { kind: 'responsibility', verb: job, name } : REFUSED;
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
  if (group === 'messages' && verb === 'answer') {
    return answerLine(rest);
  }
  if (group === 'session') {
    return sessionLine(verb, rest);
  }
  if (group === 'open') {
    return verb && FILE_URL.test(verb) && rest.length === 0 ? { kind: 'open', href: verb } : REFUSED;
  }
  return group === 'responsibility' ? responsibilityLine(verb, rest) : REFUSED;
};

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
