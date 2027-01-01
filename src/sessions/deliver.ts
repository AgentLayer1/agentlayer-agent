import { FOLDERS } from '@/config';
import { launcherFor, resumePrompt, type StartContext } from '@/sessions/launch';
import { mkdirSync, rmSync, writeFileSync } from '@/shared/home-files';
import { LIVE_STATE, readLive } from '@/live/live';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// An open session looks every few seconds while it rests (mods/live/answers.ts), and the app gives a click half a minute.
const PICKED_UP_MS = 8_000;
const LOOK_MS = 200;

export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const answerFile = (id: string): string => resolve(FOLDERS.ANSWERS, `${id}.json`);

const wasTaken = (file: string, waitMs: number): boolean => {
  const until = Date.now() + waitMs;
  while (existsSync(file)) {
    if (Date.now() >= until) {
      return false;
    }
    Bun.sleepSync(LOOK_MS);
  }
  return true;
};

/**
 * Hands `text` to a Claude Code session as the operator's own message, and says where it went. An open one takes it from
 * a file only the plugin and the operator can write (the home's secrets folder, which every agent's shell and tools are
 * kept out of), since a message in the operator's name can approve things. A closed one is opened again on it. One that
 * looks open and doesn't take it is left alone: opening it twice would put two programs on one conversation.
 */
export const deliver = (
  session: { id: string; title: string },
  text: string,
  context: StartContext,
  waitMs: number = PICKED_UP_MS
): { where: string } | { manual: string } | { error: string } => {
  const { id, title } = session;
  if (!SESSION_ID.test(id)) {
    return { error: 'the card names no session' };
  }
  const live = readLive(context.now).find(({ host, sessionId }) => host === 'claude' && sessionId === id);
  if (live && live.state !== LIVE_STATE.idle) {
    return { error: 'that session is busy or already asking you something, so answer it there' };
  }
  const file = answerFile(id);
  mkdirSync(FOLDERS.ANSWERS, { recursive: true });
  writeFileSync(file, JSON.stringify({ text }), { mode: 0o600 });
  if (wasTaken(file, waitMs)) {
    return { where: 'Sent to the open session.' };
  }
  rmSync(file, { force: true });
  return live
    ? { error: "that session looks open but didn't take it: answer it there, or close it and try again" }
    : resumePrompt({ id, title, prompt: text }, context, launcherFor(context));
};
