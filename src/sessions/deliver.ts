import { FOLDERS } from '@/config';
import { locateSession } from '@/hosts/sessions';
import { EXTRACTORS } from '@/hosts/transcripts';
import { LIVE_STATE, readLive } from '@/live/live';
import { launcherFor, resumePrompt, type StartContext } from '@/sessions/launch';
import { mkdirSync, rmSync, writeFileSync } from '@/shared/home-files';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { questionLeft } from './question-left';

// An open session looks every three seconds while it rests (mods/live/answers.ts), and the app gives a click thirty.
const PICKED_UP_MS = 8_000;
const LOOK_MS = 200;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The question a Claude Code session ends on now, read from its transcript; undefined when it ends on none. */
export const askedLast = (id: string): string | undefined => {
  const found = locateSession(id);
  return found?.host === 'claude' ? questionLeft({ turns: EXTRACTORS.claude(found.file) })?.question : undefined;
};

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

export type Delivery = { where: string } | { manual: string } | { error: string } | { movedOn: true };

/**
 * Hands the operator's `answer` to the Claude Code session that asked `question`, as their own message. It goes only
 * while that question is still the session's last word, read from its transcript now: a card can be hours old, and an
 * agent can write one. An open session takes it from the home's secrets folder, which no agent's shell or tool can
 * write; a closed one is opened again on it. One that looks open and doesn't take it is left alone, since opening it
 * too would put two programs on one conversation.
 */
export const deliver = (
  { id, question, answer }: { id: string; question: string; answer: string },
  context: StartContext,
  { waitMs = PICKED_UP_MS, asked = askedLast }: { waitMs?: number; asked?: typeof askedLast } = {}
): Delivery => {
  if (!SESSION_ID.test(id) || asked(id) !== question) {
    return { movedOn: true };
  }
  const live = readLive(context.now).find(({ host, sessionId }) => host === 'claude' && sessionId === id);
  if (live && live.state !== LIVE_STATE.idle) {
    return { error: 'that session is busy or already asking you something, so answer it there' };
  }
  const text = `On your question "${question}": ${answer}`;
  const file = resolve(FOLDERS.ANSWERS, `${id}.json`);
  mkdirSync(FOLDERS.ANSWERS, { recursive: true });
  writeFileSync(file, JSON.stringify({ text }), { mode: 0o600 });
  if (wasTaken(file, waitMs)) {
    return { where: 'Sent to the open session.' };
  }
  rmSync(file, { force: true });
  return live
    ? { error: "that session looks open but didn't take it: answer it there, or close it and try again" }
    : resumePrompt({ id, title: question, prompt: text }, context, launcherFor(context));
};
