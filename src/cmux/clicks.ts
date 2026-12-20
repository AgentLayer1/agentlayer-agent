import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { redrawHome } from '@/adapters';
import { FOLDERS } from '@/config';
import { MESSAGE_CHOICES, type MessageChoice } from '@/messages/choices';
import { decideById } from '@/messages/command';
import { actOnJob, type JobVerb } from '@/responsibilities/command';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { ACTION_STATUS, recordActivity, type ActionResult } from '@/shared/activity';
import { isRecord } from '@/shared/json-block';
import { DISCUSS_REF, startTalk, TALK_TOPICS, type TalkTopic } from './talk';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const WORKSPACE = /^--workspace=([A-Za-z0-9-]{1,64})$/;
const FILE_URL = /^file:\/\/\/\S+$/;
const EXACT = '--exact';
// What the sidebar's buttons do to a job; retiring one stays with the responsibilities skill.
const JOB_VERBS = ['run', 'pause', 'resume', 'clear'] as const satisfies readonly JobVerb[];

/** A click's line the sidebar's bridge runs; anything else is refused, so no line ever reaches a shell. */
export type ClickLine =
  | { readonly kind: 'messages'; readonly choice: MessageChoice; readonly id: string; readonly workspace?: string }
  | { readonly kind: 'responsibility'; readonly verb: (typeof JOB_VERBS)[number]; readonly name: string }
  | { readonly kind: 'session'; readonly topic: TalkTopic; readonly ref: string; readonly workspace?: string }
  | { readonly kind: 'open'; readonly href: string }
  | { readonly kind: 'refused' };

const REFUSED: ClickLine = { kind: 'refused' };

// An optional last `--workspace=<id>`: null when there is none, undefined when it isn't one.
const workspaceArg = (place: string | undefined): string | null | undefined =>
  place === undefined ? null : (WORKSPACE.exec(place)?.[1] ?? undefined);

// `messages decide <choice> <id> [--workspace=<id>]`, the workspace for Start alone.
const messagesLine = (rest: readonly string[]): ClickLine => {
  const [word, id, place, ...extra] = rest;
  const choice = MESSAGE_CHOICES.find((known) => known === word);
  const workspace = workspaceArg(place);
  if (!choice || !id || !ID.test(id) || extra.length > 0 || workspace === undefined || (workspace !== null && choice !== 'start')) {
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
  const workspace = workspaceArg(place);
  const known = topic === 'discuss' ? DISCUSS_REF.test(ref ?? '') : NAME_PATTERN.test(ref ?? '');
  return topic && ref && known && workspace !== undefined && extra.length === 0
    ? { kind: 'session', topic, ref, ...(workspace ? { workspace } : {}) }
    : REFUSED;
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

export const opensSession = (click: ClickLine): click is Extract<ClickLine, { kind: 'messages' | 'session' }> =>
  (click.kind === 'messages' && click.choice === 'start') || click.kind === 'session';

/** The path of `href` when it is the home's folder or one of its projects' in the sidebar's data; null otherwise. */
export const folderIn = (href: string, data: unknown): string | null => {
  const projects = isRecord(data) && Array.isArray(data.projects) ? data.projects.filter(isRecord) : [];
  const folders = [isRecord(data) ? data.folder : undefined, ...projects.map((project) => project.folder)];
  return folders.includes(href) ? fileURLToPath(href) : null;
};

const sidebarData = (): unknown => {
  try {
    return JSON.parse(readFileSync(join(FOLDERS.SIDEBAR_FEED, 'data.json'), 'utf8'));
  } catch {
    return null;
  }
};

const openFolder = (href: string): ActionResult => {
  const path = folderIn(href, sidebarData());
  if (!path) {
    return { status: ACTION_STATUS.failed, line: 'Refused: not one of this agent’s folders.' };
  }
  return Bun.spawnSync(['/usr/bin/open', path]).exitCode === 0
    ? { status: ACTION_STATUS.applied, line: `Opened ${basename(path)} in Finder.` }
    : { status: ACTION_STATUS.failed, line: `Finder didn’t open ${basename(path)}.` };
};

const planOf = (click: Exclude<ClickLine, { kind: 'refused' | 'open' }>) => {
  switch (click.kind) {
    case 'messages':
      return { verb: click.choice, target: click.id, run: () => decideById(click.choice, click.id, click.workspace) };
    case 'session':
      return { verb: click.topic, target: click.ref, run: () => startTalk(click.topic, click.ref, click.workspace) };
    case 'responsibility':
      return { verb: click.verb, target: click.name, run: () => actOnJob(click.verb, click.name) };
  }
};

/**
 * Runs one of the sidebar's clicks the way the CLI would; every one but a folder opening is recorded and redraws the
 * feed. A line outside the grammar is refused and recorded nowhere.
 */
export const runClick = async (click: ClickLine): Promise<ActionResult> => {
  if (click.kind === 'refused') {
    return { status: ACTION_STATUS.failed, line: "Refused: only the sidebar's buttons run here." };
  }
  if (click.kind === 'open') {
    return openFolder(click.href);
  }
  const { verb, target, run } = planOf(click);
  const result = await Promise.resolve()
    .then(run)
    .catch((error: unknown): ActionResult => ({
      status: ACTION_STATUS.failed,
      line: `Didn't work: ${error instanceof Error ? error.message : String(error)}`
    }));
  recordActivity({ verb, target, ...result });
  redrawHome(FOLDERS.HOME);
  return result;
};
