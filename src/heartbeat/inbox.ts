import { FOLDERS } from '@/config';
import { KIND_PATTERN, NAME_PATTERN } from '@/responsibilities/schema';
import { mkdirSync, renameSync, rmSync, writeFileSync } from '@/shared/home-files';
import { isRecord } from '@/shared/json-block';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const EVENT_MAX_BYTES = 64 * 1024;
// Short and plain, so the log and the tick's list of ids already taken stay readable.
const ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const SOURCE_MAX = 64;
const TMP = '.tmp';
const REJECTED = 'rejected';
const EVENT_EXTENSION = '.json';

export type EventValue = string | number | boolean | null;

/**
 * One event in `.state/inbox/`, a file each: what happened (`kind`), who wrote it, when, and optionally the one job it
 * names. `data` is untrusted input, never an instruction.
 */
export interface HeartbeatEvent {
  readonly v: 1;
  readonly id: string;
  readonly kind: string;
  readonly source: string;
  readonly at: string;
  readonly job?: string;
  readonly data?: Readonly<Record<string, EventValue>>;
}

/** The event that raised a run, as its brief quotes it: untrusted input, never an instruction. */
export type TriggerEvent = Pick<HeartbeatEvent, 'kind' | 'source' | 'at' | 'data'>;

export const triggerOf = ({ kind, source, at, data }: HeartbeatEvent): TriggerEvent => ({
  kind,
  source,
  at,
  ...(data ? { data } : {})
});

export interface InboxEntry {
  readonly event: HeartbeatEvent;
  readonly file: string;
}

export type EventCheck =
  | { readonly ok: true; readonly event: HeartbeatEvent }
  | { readonly ok: false; readonly problem: string };

const isEventValue = (value: unknown): value is EventValue =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value));

const isFlat = (value: unknown): value is Record<string, EventValue> =>
  isRecord(value) && Object.values(value).every(isEventValue);

/** Whether a value read back from the job book is an event a brief can quote. */
export const isTriggerEvent = (value: unknown): value is TriggerEvent =>
  isRecord(value) &&
  typeof value.kind === 'string' &&
  typeof value.source === 'string' &&
  typeof value.at === 'string' &&
  (value.data === undefined || isFlat(value.data));

const REQUIRED = ['id', 'kind', 'source', 'at'] as const;

const problemOf = (raw: Record<string, unknown>): string | null => {
  const missing = REQUIRED.filter((key) => typeof raw[key] !== 'string');
  const { id, kind, source, at, job, data } = raw;
  return (
    [
      raw.v === 1 ? null : 'v: must be 1',
      missing.length ? `missing: ${missing.join(', ')}` : null,
      typeof id === 'string' && !ID_PATTERN.test(id) ? 'id: 1 to 128 of A-Z a-z 0-9 . _ -' : null,
      typeof kind === 'string' && !KIND_PATTERN.test(kind) ? 'kind: 1 to 128 of a-z 0-9 . _ : -' : null,
      typeof source === 'string' && (source.length === 0 || source.length > SOURCE_MAX)
        ? `source: 1 to ${SOURCE_MAX} characters`
        : null,
      typeof at === 'string' && !(ISO_TIME.test(at) && Number.isFinite(Date.parse(at)))
        ? 'at: an ISO time (2026-12-11T12:00:00Z)'
        : null,
      job !== undefined && !(typeof job === 'string' && NAME_PATTERN.test(job))
        ? 'job: a job name (lowercase letters, digits, hyphens)'
        : null,
      data !== undefined && !isFlat(data) ? 'data: a flat object of strings, numbers, booleans or null' : null
    ].find((problem) => problem !== null) ?? null
  );
};

/** An event checked against the contract, with only its known fields kept, or the first reason it breaks it. */
export const checkEvent = (raw: unknown): EventCheck => {
  if (!isRecord(raw)) {
    return { ok: false, problem: 'not a JSON object' };
  }
  const problem = problemOf(raw);
  if (problem) {
    return { ok: false, problem };
  }
  const { id, kind, source, at, job, data } = raw;
  return typeof id === 'string' && typeof kind === 'string' && typeof source === 'string' && typeof at === 'string'
    ? {
        ok: true,
        event: {
          v: 1,
          id,
          kind,
          source,
          at,
          ...(typeof job === 'string' ? { job } : {}),
          ...(isFlat(data) ? { data } : {})
        }
      }
    : { ok: false, problem: 'missing: id, kind, source or at' };
};

/** A fresh event id for a writer that has none of its own, `<prefix>-<uuid>`. */
export const newEventId = (prefix: string): string => `${prefix}-${randomUUID()}`;

/**
 * Puts one event in the inbox: written under `.tmp/`, then renamed in, so a reader sees all of it or none. Throws when
 * it breaks the contract. Returns its file.
 */
export const emitEvent = (event: HeartbeatEvent, folder: string = FOLDERS.INBOX): string => {
  const checked = checkEvent(event);
  if (!checked.ok) {
    throw new Error(`not a heartbeat event: ${checked.problem}`);
  }
  const text = `${JSON.stringify(checked.event)}\n`;
  if (Buffer.byteLength(text) > EVENT_MAX_BYTES) {
    throw new Error(`not a heartbeat event: over ${EVENT_MAX_BYTES / 1024} KB`);
  }
  // A name of its own, not the id: two ids differing only in case would share a file on a case-insensitive disk.
  const name = `${randomUUID()}${EVENT_EXTENSION}`;
  const staged = join(folder, TMP, name);
  const file = join(folder, name);
  mkdirSync(join(folder, TMP), { recursive: true });
  writeFileSync(staged, text);
  renameSync(staged, file);
  return file;
};

type Candidate =
  | { readonly kind: 'event'; readonly event: HeartbeatEvent }
  | { readonly kind: 'invalid'; readonly problem: string }
  | { readonly kind: 'gone' };

const readCandidate = (file: string, size: number): Candidate => {
  if (size > EVENT_MAX_BYTES) {
    return { kind: 'invalid', problem: `over ${EVENT_MAX_BYTES / 1024} KB` };
  }
  const text = (() => {
    try {
      return readFileSync(file, 'utf-8');
    } catch {
      return null;
    }
  })();
  if (text === null) {
    return { kind: 'gone' };
  }
  const parsed: unknown = (() => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  })();
  if (parsed === undefined) {
    return { kind: 'invalid', problem: 'not JSON' };
  }
  const checked = checkEvent(parsed);
  return checked.ok ? { kind: 'event', event: checked.event } : { kind: 'invalid', problem: checked.problem };
};

// The file goes aside with its reason beside it, so a bad writer is visible and the inbox never chokes on it twice. It
// takes a name of its own there, which a long one with `.reason.txt` added can't overflow; the reason keeps the original.
const reject = (folder: string, name: string, problem: string): void => {
  const rejected = join(folder, REJECTED);
  const aside = randomUUID();
  mkdirSync(rejected, { recursive: true });
  try {
    renameSync(join(folder, name), join(rejected, `${aside}${EVENT_EXTENSION}`));
  } catch {
    return;
  }
  writeFileSync(join(rejected, `${aside}.reason.txt`), `${name}: ${problem}\n`);
};

const waiting = (folder: string): { readonly name: string; readonly mtimeMs: number; readonly size: number }[] =>
  (existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : [])
    .filter((entry) => entry.isFile() && entry.name.endsWith(EVENT_EXTENSION))
    .flatMap((entry) => {
      const found = statSync(join(folder, entry.name), { throwIfNoEntry: false });
      return found ? [{ name: entry.name, mtimeMs: found.mtimeMs, size: found.size }] : [];
    })
    .sort((first, second) => first.mtimeMs - second.mtimeMs || first.name.localeCompare(second.name));

/**
 * The valid events among the `limit` oldest files, oldest first: invalid ones count toward the limit, and each moves to
 * `rejected/` with its reason beside it. Nothing is taken until `consumeEvents` deletes it.
 */
export const readInbox = ({
  limit,
  folder = FOLDERS.INBOX
}: {
  readonly limit: number;
  readonly folder?: string;
}): InboxEntry[] =>
  waiting(folder)
    .slice(0, limit)
    .flatMap(({ name, size }) => {
      const file = join(folder, name);
      const candidate = readCandidate(file, size);
      if (candidate.kind === 'invalid') {
        reject(folder, name, candidate.problem);
      }
      return candidate.kind === 'event' ? [{ event: candidate.event, file }] : [];
    });

/** How many events wait in the inbox, and how many it rejected. */
export const inboxCounts = (folder: string = FOLDERS.INBOX): { waiting: number; rejected: number } => ({
  waiting: waiting(folder).length,
  rejected: waiting(join(folder, REJECTED)).length
});

/** Deletes the events taken, so no later read sees them again. */
export const consumeEvents = (entries: readonly InboxEntry[]): void =>
  entries.forEach(({ file }) => rmSync(file, { force: true }));
