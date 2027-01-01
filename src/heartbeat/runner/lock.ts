import { FILES } from '@/config';
import { readRunner } from '@/heartbeat/view';
import { linkSync, rmSync } from '@/shared/home-files';
import { withLease } from '@/shared/update-json';
import { writeFileAtomic } from '@/shared/utils';
import { isLive, type RunnerLock } from '../../../mods/heartbeat/contract';

const textOf = (lock: RunnerLock): string => `${JSON.stringify(lock)}\n`;

const isTaken = (error: unknown): boolean => error instanceof Error && Reflect.get(error, 'code') === 'EEXIST';

// Only where there is none: a lock another runner made in between stays, whole.
const create = (lock: RunnerLock): boolean => {
  const draft = `${FILES.RUNNER}.${process.pid}`;
  writeFileAtomic(draft, textOf(lock));
  try {
    linkSync(draft, FILES.RUNNER);
    return true;
  } catch (error) {
    if (isTaken(error)) {
      return false;
    }
    throw error;
  } finally {
    rmSync(draft, { force: true });
  }
};

/**
 * Takes the heartbeat's lock when nobody holds it or its holder stopped beating; else returns the lock that stands. A
 * stale one is read again right before it is replaced, since its holder may only have slept.
 */
export const takeLock = (lock: RunnerLock, now: () => number): RunnerLock | null =>
  withLease(FILES.RUNNER, (held) => {
    if (create(lock)) {
      return null;
    }
    const found = readRunner();
    if (found && isLive(found, now())) {
      return found;
    }
    held();
    writeFileAtomic(FILES.RUNNER, textOf(lock));
    return null;
  });

/** Writes the lock's beat while it still carries `token`; false once it is another runner's, or gone. */
export const beatLock = (token: string, now: () => number): boolean =>
  withLease(FILES.RUNNER, (held) => {
    const found = readRunner();
    if (found?.token !== token) {
      return false;
    }
    held();
    writeFileAtomic(FILES.RUNNER, textOf({ ...found, beatAt: new Date(now()).toISOString() }));
    return true;
  });

/** Whether the lock is still `token`'s, its beat renewed first when a sleep let it go stale. */
export const holdsLock = (token: string, now: () => number): boolean => {
  const found = readRunner();
  return found?.token === token && (isLive(found, now()) || beatLock(token, now));
};

/** Removes the lock while it still carries `token`; whether it did. */
export const dropLock = (token: string): boolean =>
  withLease(FILES.RUNNER, (held) => {
    if (readRunner()?.token !== token) {
      return false;
    }
    held();
    rmSync(FILES.RUNNER, { force: true });
    return true;
  });
