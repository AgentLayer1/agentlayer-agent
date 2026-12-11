import { FOLDERS } from '@/config';
import { isRecord } from '@/shared/json-block';
import { writeJsonAtomic } from '@/shared/utils';
import { NAME_PATTERN } from '@/responsibilities/schema';
import { EMPTY_STATE, RUN_STATE, type ResponsibilityState } from '@/responsibilities/rules';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `.state/responsibilities/`: a state file per responsibility (one writer at a time, the heartbeat during a run), the
 * day's home-wide counts, and request files other sessions drop for the heartbeat to apply. Every surface reads here and
 * none writes state directly.
 */
// The scheduler's own files start with a character no responsibility's name can, so a job never shares one.
const DAY_FILE = '_day.json';
const REQUESTS = 'requests';

export interface DayCounts {
  readonly day: string;
  readonly runs: number;
  readonly notifications: number;
}

/** Only "run now" travels as a request: pause, resume and retire are edits to the definition file, which the heartbeat rereads. */
export const REQUEST_VERB = { run: 'run' } as const;
export type RequestVerb = (typeof REQUEST_VERB)[keyof typeof REQUEST_VERB];

export interface Request {
  readonly name: string;
  readonly verb: RequestVerb;
  readonly at: string;
  readonly file: string;
}

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf-8'));
  } catch {
    return null;
  }
};

const stateFile = (dir: string, name: string): string => resolve(dir, `${name}.json`);

const isRunState = (value: unknown): value is ResponsibilityState['state'] =>
  Object.values(RUN_STATE).some((state) => state === value);

/** A responsibility's state, or the empty state when it has none yet or its file can't be read. */
export const readState = (name: string, dir: string = FOLDERS.RESPONSIBILITY_STATE): ResponsibilityState => {
  const raw = readJson(stateFile(dir, name));
  if (!isRecord(raw) || !isRunState(raw.state) || typeof raw.runsToday !== 'number' || !Array.isArray(raw.history)) {
    return EMPTY_STATE;
  }
  return raw as unknown as ResponsibilityState; // shape checked on the fields every reader relies on above
};

export const writeState = (name: string, state: ResponsibilityState, dir: string = FOLDERS.RESPONSIBILITY_STATE): void => {
  if (!NAME_PATTERN.test(name)) {
    throw new Error(`not a responsibility name: ${name}`);
  }
  writeJsonAtomic(stateFile(dir, name), state);
};

export const readDay = (day: string, dir: string = FOLDERS.RESPONSIBILITY_STATE): DayCounts => {
  const raw = readJson(resolve(dir, DAY_FILE));
  return isRecord(raw) && raw.day === day && typeof raw.runs === 'number' && typeof raw.notifications === 'number'
    ? { day, runs: raw.runs, notifications: raw.notifications }
    : { day, runs: 0, notifications: 0 };
};

export const writeDay = (counts: DayCounts, dir: string = FOLDERS.RESPONSIBILITY_STATE): void =>
  writeJsonAtomic(resolve(dir, DAY_FILE), counts);

/** Drops a request for the heartbeat; written atomically under a unique name, so two sessions never collide. */
export const dropRequest = (name: string, verb: RequestVerb, at: string, dir: string = FOLDERS.RESPONSIBILITY_STATE): string => {
  if (!NAME_PATTERN.test(name)) {
    throw new Error(`not a responsibility name: ${name}`);
  }
  const file = resolve(dir, REQUESTS, `${name}.${verb}.${at.replace(/[^0-9]/g, '')}.json`);
  writeJsonAtomic(file, { name, verb, at });
  return file;
};

/** Pending requests, oldest first. Unreadable or foreign files are left alone. */
export const readRequests = (dir: string = FOLDERS.RESPONSIBILITY_STATE): Request[] => {
  const folder = resolve(dir, REQUESTS);
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder)
    .filter((entry) => entry.endsWith('.json'))
    .map((entry) => ({ entry, raw: readJson(resolve(folder, entry)) }))
    .flatMap(({ entry, raw }) => {
      const verb = isRecord(raw) ? Object.values(REQUEST_VERB).find((value) => value === raw.verb) : undefined;
      return isRecord(raw) && verb && typeof raw.name === 'string' && NAME_PATTERN.test(raw.name) && typeof raw.at === 'string'
        ? [{ name: raw.name, verb, at: raw.at, file: resolve(folder, entry) }]
        : [];
    })
    .sort((first, second) => first.at.localeCompare(second.at));
};

export const clearRequest = (request: Request): void => rmSync(request.file, { force: true });
