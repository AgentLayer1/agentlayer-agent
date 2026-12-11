import { isRecord } from '@/shared/json-block';
import { invalidJson, writeJsonAtomic } from '@/shared/utils';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// A lease is held for milliseconds, and never waits on another's longer than WAIT_MS, so one untouched this long belongs to
// a process that died holding it.
const STALE_MS = 15_000;
const WAIT_MS = 2_000;
const RETRY_MS = 10;

/**
 * What an update returns: the file's next value, and what the caller wants back from the decision made against it.
 */
export interface JsonUpdate<T, R> {
  next: T;
  result: R;
}

const sleep = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const isTaken = (error: unknown): boolean => error instanceof Error && 'code' in error && error.code === 'EEXIST';

const create = (lock: string, token: string): boolean => {
  try {
    writeFileSync(lock, token, { flag: 'wx' });
    return true;
  } catch (error) {
    if (isTaken(error)) {
      return false;
    }
    throw error;
  }
};

// Moved aside before it's removed, so of two processes that both saw it stale, neither removes a lease taken since.
const clearStale = (lock: string, staleIno: number): void => {
  const aside = `${lock}.${randomUUID()}.stale`;
  try {
    renameSync(lock, aside);
  } catch {
    return;
  }
  if (statSync(aside, { throwIfNoEntry: false })?.ino !== staleIno) {
    try {
      linkSync(aside, lock);
    } catch {
      // A third process holds the lock now; the lease moved aside is already lost.
    }
  }
  rmSync(aside, { force: true });
};

const acquire = (path: string, lock: string, token: string, deadline: number): void => {
  if (create(lock, token)) {
    return;
  }
  const held = statSync(lock, { throwIfNoEntry: false });
  const age = held ? Date.now() - held.mtimeMs : 0;
  if (held && age >= STALE_MS) {
    clearStale(lock, held.ino);
  } else if (Date.now() >= deadline) {
    throw new Error(
      `${path} is busy: another process has held ${lock} for ${Math.round(age / 1000)}s. Try again; if nothing else is running, remove the lock.`
    );
  } else {
    sleep(RETRY_MS + Math.floor(Math.random() * RETRY_MS));
  }
  acquire(path, lock, token, deadline);
};

const release = (lock: string, token: string): void => {
  try {
    if (readFileSync(lock, 'utf-8') === token) {
      rmSync(lock, { force: true });
    }
  } catch {
    // Already gone: taken over as stale after this process held it too long.
  }
};

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf-8');
  } catch {
    return null;
  }
};

// A missing file reads as undefined; one that isn't a JSON object throws, so it is never written over.
const readData = (path: string): unknown => {
  const raw = readText(path);
  if (raw === null) {
    return undefined;
  }
  const data: unknown = (() => {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  })();
  if (!isRecord(data)) {
    throw new Error(invalidJson(path));
  }
  return data;
};

/**
 * Reads a JSON file, applies `update` to it and writes the result atomically, all under the file's lock, so concurrent
 * writers never lose each other's changes. A missing file parses from `undefined`; one that won't parse is never written.
 */
export const updateJson = <T, R>(
  path: string,
  parse: (data: unknown) => T,
  update: (current: T) => JsonUpdate<T, R>
): R => {
  const lock = `${path}.lock`;
  const token = randomUUID();
  mkdirSync(dirname(path), { recursive: true });
  acquire(path, lock, token, Date.now() + WAIT_MS);
  try {
    const current = parse(readData(path));
    const { next, result } = update(current);
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      writeJsonAtomic(path, next);
    }
    return result;
  } finally {
    release(lock, token);
  }
};
