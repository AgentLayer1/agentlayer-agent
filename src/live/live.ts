import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FOLDERS } from '@/config';
import { rmSync } from '@/shared/home-files';
import { isRecord } from '@/shared/json-block';
import { writeJsonAtomic } from '@/shared/utils';

export const LIVE_STATE = {
  working: 'working',
  waitingInput: 'waiting-input',
  needsPermission: 'needs-permission',
  idle: 'idle'
} as const;
export type LiveState = (typeof LIVE_STATE)[keyof typeof LIVE_STATE];

/** One session's live state, written by its own hooks: what it is doing, since when, and when it last said so. */
export interface LiveSession {
  readonly host: string;
  readonly sessionId: string;
  readonly state: LiveState;
  readonly since: string;
  readonly beat: string;
}

// A working session that hasn't said so in this long has stopped without its end hook (a crash, a closed laptop lid).
const WORKING_STALE_MS = 10 * 60_000;
// A session silent for a day is left out of the list. Its file stays longer than a question it was left on can be a card
// (responsibilities/checks/loose-ends.ts), since an open tab says nothing while it rests.
const GONE_MS = 24 * 60 * 60_000;
const KEPT_MS = 4 * GONE_MS;

export const isLiveState = (value: unknown): value is LiveState => Object.values(LIVE_STATE).some((state) => state === value);

const fileOf = (host: string, sessionId: string, dir: string): string =>
  resolve(dir, `${host}-${sessionId.replace(/[^\w.-]/g, '_')}.json`);

const readOne = (path: string): LiveSession | null => {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf-8'));
    return isRecord(data) &&
      typeof data.host === 'string' &&
      typeof data.sessionId === 'string' &&
      isLiveState(data.state) &&
      typeof data.since === 'string' &&
      typeof data.beat === 'string'
      ? { host: data.host, sessionId: data.sessionId, state: data.state, since: data.since, beat: data.beat }
      : null;
  } catch {
    return null;
  }
};

/**
 * Records a session's state: `since` moves only when the state changes, `beat` on every call, so a long piece of work
 * that keeps saying so never reads as stopped.
 */
export const writeLive = (host: string, sessionId: string, state: LiveState, now: Date = new Date(), dir: string = FOLDERS.LIVE_STATE): void => {
  const path = fileOf(host, sessionId, dir);
  const current = readOne(path);
  const at = now.toISOString();
  writeJsonAtomic(path, { host, sessionId, state, since: current?.state === state ? current.since : at, beat: at });
};

/** A session's recorded state, or undefined when it has none. */
export const liveStateOf = (host: string, sessionId: string, dir: string = FOLDERS.LIVE_STATE): LiveState | undefined =>
  readOne(fileOf(host, sessionId, dir))?.state;

/**
 * The state a host's approval prompt, which no hook sees, sets: waiting on a permission while it shows, then working
 * again (idle when the agent stopped); null when the hooks' state stands.
 */
export const promptState = (prompting: boolean, recorded: LiveState | undefined, agentIdle: boolean): LiveState | null => {
  if (prompting) {
    return recorded === LIVE_STATE.needsPermission ? null : LIVE_STATE.needsPermission;
  }
  if (recorded !== LIVE_STATE.needsPermission) {
    return null;
  }
  return agentIdle ? LIVE_STATE.idle : LIVE_STATE.working;
};

/** A session's end: its file goes. */
export const endLive = (host: string, sessionId: string, dir: string = FOLDERS.LIVE_STATE): void => {
  rmSync(fileOf(host, sessionId, dir), { force: true });
};

/** Whether a session may still be open in some tab: it never said it ended. One that crashed reads as open until its file goes. */
export const mayBeOpen = (host: string, sessionId: string, dir: string = FOLDERS.LIVE_STATE): boolean =>
  existsSync(fileOf(host, sessionId, dir));

/**
 * The sessions open now, newest change first: a working one silent past ten minutes is left out as stopped, one silent
 * for a day as gone, and a file four days old is removed.
 */
export const readLive = (now: Date = new Date(), dir: string = FOLDERS.LIVE_STATE): LiveSession[] => {
  if (!existsSync(dir)) {
    return [];
  }
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  const sessions = files.flatMap((name) => {
    const path = resolve(dir, name);
    const session = readOne(path);
    const age = session ? now.getTime() - Date.parse(session.beat) : Infinity;
    if (age > KEPT_MS) {
      rmSync(path, { force: true });
    }
    return session && age <= GONE_MS && !(session.state === LIVE_STATE.working && age > WORKING_STALE_MS) ? [session] : [];
  });
  return sessions.toSorted((first, second) => second.since.localeCompare(first.since));
};
