import { FOLDERS } from '@/config';
import { isLaunchedIn, locateSession } from '@/hosts/sessions';
import { EXTRACTORS } from '@/hosts/transcripts';
import { LIVE_STATE, readLive } from '@/live/live';
import type { Asker } from '@/proposals/question';
import { launcherFor, resumePrompt, type StartContext } from '@/sessions/launch';
import { mkdirSync, rmSync, writeFileSync } from '@/shared/home-files';
import { isRecord } from '@/shared/json-block';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { questionLeft, type QuestionLeft } from './question-left';

// An open session looks every three seconds while it rests (mods/live/answers.ts), and the app gives a click thirty.
// One that took the answer then gets a little longer to say how it went.
const WAITS = { pickUpMs: 8_000, saidMs: 5_000 };
const LOOK_MS = 200;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The question a session ends on now: null when it ends on none, undefined when this home has no such session. */
export type AskedLast = (id: string) => QuestionLeft | null | undefined;

/** Read from the Claude Code session's own transcript. */
export const askedLast: AskedLast = (id) => {
  const found = locateSession(id);
  return found?.host === 'claude' && isLaunchedIn(found.file, FOLDERS.HOME) ? questionLeft({ turns: EXTRACTORS.claude(found.file) }) : undefined;
};

/** What answering needs beside what a Start does. */
export interface AnswerContext extends StartContext {
  asked: AskedLast;
}

// Whether the session said this very press went in; undefined until it says.
const receiptOf = (file: string, press: string): boolean | undefined => {
  try {
    const receipt: unknown = JSON.parse(readFileSync(file, 'utf-8'));
    return isRecord(receipt) && receipt.press === press ? receipt.taken === true : undefined;
  } catch {
    return undefined;
  }
};

const receiptWithin = (file: string, press: string, waitMs: number): boolean | undefined => {
  const until = Date.now() + waitMs;
  while (Date.now() < until && receiptOf(file, press) === undefined) {
    Bun.sleepSync(LOOK_MS);
  }
  return receiptOf(file, press);
};

// Taking the message back works only while no session has taken it: whoever removes the file has it.
const isTakenBack = (file: string): boolean => {
  try {
    rmSync(file);
    return true;
  } catch {
    return false;
  }
};

export type Delivery = { where: string } | { manual: string } | { error: string } | { movedOn: true };

/**
 * Hands the operator's `answer` to the Claude Code session that asked `question`, as their own message. It goes only
 * while the turn that asked is still the session's last, read from its transcript now: a card can be hours old, and an
 * agent can write one. An open session takes it from the home's secrets folder, which no agent's shell or tool can
 * write, and says whether it went in; a closed one is opened again on it. One that took it and says nothing more is
 * never sent it twice, and one that looks open and doesn't take it is left alone, since opening it too would put two
 * programs on one conversation.
 */
export const deliver = (
  { asker: { session: id, turn }, question, answer }: { asker: Asker; question: string; answer: string },
  context: AnswerContext,
  { pickUpMs, saidMs }: typeof WAITS = WAITS
): Delivery => {
  const left = SESSION_ID.test(id) ? context.asked(id) : undefined;
  if (left === undefined) {
    return { error: "that session's conversation isn't here to read" };
  }
  if (left?.turn !== turn || left.question !== question) {
    return { movedOn: true };
  }
  const live = readLive(context.now).find(({ host, sessionId }) => host === 'claude' && sessionId === id);
  if (live && live.state !== LIVE_STATE.idle) {
    return { error: 'that session is busy or already asking you something, so answer it there' };
  }
  const text = `On your question "${question}": ${answer}`;
  const press = randomUUID();
  const file = resolve(FOLDERS.ANSWERS, `${id}.json`);
  const receipt = resolve(FOLDERS.ANSWERS, `${id}.said.json`);
  mkdirSync(FOLDERS.ANSWERS, { recursive: true });
  writeFileSync(file, JSON.stringify({ press, text }), { mode: 0o600 });
  const early = receiptWithin(receipt, press, pickUpMs);
  const isBack = early === undefined && isTakenBack(file);
  const taken = isBack ? undefined : (early ?? receiptWithin(receipt, press, saidMs));
  rmSync(receipt, { force: true });
  if (isBack && !live) {
    return resumePrompt({ id, title: question, prompt: text }, context, launcherFor(context));
  }
  if (isBack || taken === false) {
    return { error: "that session looks open but didn't take it: answer it there, or close it and try again" };
  }
  return { where: taken ? 'Sent to the open session.' : 'The open session has it, but never said it went in: look there.' };
};
