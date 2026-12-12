import { FILES } from '@/config';
import { isRecord } from '@/shared/json-block';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Where the console runs, as cmux names its tab and workspace. */
export interface ConsolePlace {
  readonly surfaceId: string;
  readonly workspaceId: string;
}

interface ConsoleClaim extends ConsolePlace {
  readonly pid: number;
}

const readClaim = (): ConsoleClaim | null => {
  try {
    const data: unknown = JSON.parse(readFileSync(FILES.CONSOLE, 'utf-8'));
    return isRecord(data) &&
      typeof data.pid === 'number' &&
      typeof data.surfaceId === 'string' &&
      typeof data.workspaceId === 'string'
      ? { pid: data.pid, surfaceId: data.surfaceId, workspaceId: data.workspaceId }
      : null;
  } catch {
    return null;
  }
};

// A process another user owns answers EPERM: it lives all the same.
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
};

/** The console's tab while its process lives; null when none was claimed, or its owner is gone. */
export const consolePlace = (): ConsolePlace | null => {
  const claim = readClaim();
  return claim && alive(claim.pid) ? { surfaceId: claim.surfaceId, workspaceId: claim.workspaceId } : null;
};

/**
 * Claims the home's console for this process, atomically: the file is created only when there is none, and a claim
 * whose owner is gone is cleared once. Returns the live owner's pid when another console holds it.
 */
export const claimConsole = (place: ConsolePlace, pid: number = process.pid): number | null => {
  mkdirSync(dirname(FILES.CONSOLE), { recursive: true });
  const write = (): boolean => {
    try {
      writeFileSync(FILES.CONSOLE, `${JSON.stringify({ pid, ...place })}\n`, { flag: 'wx' });
      return true;
    } catch {
      return false;
    }
  };
  if (write()) {
    return null;
  }
  const held = readClaim();
  if (held && held.pid !== pid && alive(held.pid)) {
    return held.pid;
  }
  rmSync(FILES.CONSOLE, { force: true });
  return write() ? null : (readClaim()?.pid ?? -1);
};

/** Gives the console up, only when this process holds it. */
export const releaseConsole = (pid: number = process.pid): void => {
  if (readClaim()?.pid === pid) {
    rmSync(FILES.CONSOLE, { force: true });
  }
};
