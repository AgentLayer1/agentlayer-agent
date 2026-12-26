import { mkdirSync, rmSync, writeFileSync } from '@/shared/home-files';
import { isRecord } from '@/shared/json-block';
import { invalidJson, writeJsonAtomic } from '@/shared/utils';
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

// A lease names its holder's pid and is never taken while that process lives. A reused pid could keep a dead holder's
// lease forever, so one this old is taken anyway; a holder still alive then finds it lost before writing, and throws.
const CEILING_MS = 10 * 60_000;
// Older code's leases carry no pid, and its holders kept them for milliseconds.
const PIDLESS_STALE_MS = 15_000;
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

const codeOf = (error: unknown): unknown => (error instanceof Error && 'code' in error ? error.code : undefined);

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf-8');
  } catch {
    return null;
  }
};

const create = (lock: string, lease: string): boolean => {
  try {
    writeFileSync(lock, lease, { flag: 'wx' });
    return true;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') {
      return false;
    }
    throw error;
  }
};

const holderOf = (lease: string): number | null => {
  const pid = Number(lease.split(' ')[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
};

// EPERM means the process exists but isn't ours to signal, so only ESRCH says the holder is gone.
const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return codeOf(error) !== 'ESRCH';
  }
};

const isStale = (lease: string, ageMs: number): boolean => {
  if (ageMs >= CEILING_MS) {
    return true;
  }
  const pid = holderOf(lease);
  return pid === null ? ageMs >= PIDLESS_STALE_MS : !isAlive(pid);
};

// Removed only while it still holds the lease judged, so a lease taken since is never the one removed.
const removeIfStill = (lock: string, lease: string): void => {
  if (readText(lock) === lease) {
    rmSync(lock, { force: true });
  }
};

const acquire = (path: string, lock: string, lease: string, deadline: number): void => {
  if (create(lock, lease)) {
    return;
  }
  const held = readText(lock);
  const found = statSync(lock, { throwIfNoEntry: false });
  const age = found ? Date.now() - found.mtimeMs : 0;
  if (held !== null && found && isStale(held, age)) {
    removeIfStill(lock, held);
  } else if (Date.now() >= deadline) {
    throw new Error(
      `${path} is busy: another process has held ${lock} for ${Math.round(age / 1000)}s. Try again; if nothing else is running, remove the lock.`
    );
  } else {
    sleep(RETRY_MS + Math.floor(Math.random() * RETRY_MS));
  }
  acquire(path, lock, lease, deadline);
};

/**
 * A JSON file's data: undefined when it is missing; throws when it isn't a JSON object, so it is never written over.
 */
export const readJsonData = (path: string): unknown => {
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
 * Runs `work` holding `path`'s lease. `held` throws once the lease is no longer this process's: call it right before
 * each write, so a holder whose lease was taken never publishes.
 */
export const withLease = <R>(path: string, work: (held: () => void) => R): R => {
  const lock = `${path}.lock`;
  const lease = `${process.pid} ${randomUUID()}`;
  mkdirSync(dirname(path), { recursive: true });
  acquire(path, lock, lease, Date.now() + WAIT_MS);
  const held = (): void => {
    if (readText(lock) !== lease) {
      throw new Error(`${path} was left as it was: another process took ${lock} while this one held it.`);
    }
  };
  try {
    return work(held);
  } finally {
    removeIfStill(lock, lease);
  }
};

/**
 * Reads a JSON file, applies `update` to it and writes the result atomically, all under the file's lease, so concurrent
 * writers never lose each other's changes. A missing file parses from `undefined`; one that won't parse is never written.
 * Keep `update` quick and free of subprocesses: every other writer of the file waits on it.
 */
export const updateJson = <T, R>(
  path: string,
  parse: (data: unknown) => T,
  update: (current: T) => JsonUpdate<T, R>
): R =>
  withLease(path, (held) => {
    const current = parse(readJsonData(path));
    const { next, result } = update(current);
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      held();
      writeJsonAtomic(path, next);
    }
    return result;
  });
