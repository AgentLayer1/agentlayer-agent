import { FOLDERS } from '@/config';
import { claudeSessionsOf } from '@/hosts/sessions';
import { mayBeOpen } from '@/live/live';
import type { Asker } from '@/proposals/question';
import { launcherFor, resumePrompt, type StartContext } from '@/sessions/launch';
import { questionLeft, type QuestionLeft } from './question-left';

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The question a session ends on now: null when it ends on none, undefined when this home has no such session. */
export type AskedLast = (id: string) => QuestionLeft | null | undefined;

/** Read from the session's transcript just as the check that made its card reads it, so the two always agree. */
export const askedLast: AskedLast = (id) => {
  const [session] = claudeSessionsOf(FOLDERS.HOME, { id });
  return session && questionLeft(session);
};

/** What answering needs beside what a Start does. */
export interface AnswerContext extends StartContext {
  asked: AskedLast;
}

export type Delivery = ReturnType<typeof resumePrompt> | { movedOn: true };

/**
 * Opens the closed Claude Code session that asked `question` again on the operator's `answer`. It goes only while the
 * turn that asked is still the session's last, read from its transcript now: a card can be hours old, and an agent can
 * write one. A session that may be open is left alone: nothing can hand it a message that an agent couldn't forge, and
 * opening it again would put two programs on one conversation.
 */
export const deliver = (
  { asker: { session: id, turn }, question, answer }: { asker: Asker; question: string; answer: string },
  context: AnswerContext
): Delivery => {
  const left = SESSION_ID.test(id) ? context.asked(id) : undefined;
  if (left === undefined) {
    return { error: "that session's conversation isn't here to read" };
  }
  if (left?.turn !== turn || left.question !== question) {
    return { movedOn: true };
  }
  return mayBeOpen('claude', id)
    ? { error: 'that session is open again, so answer it there' }
    : resumePrompt({ id, title: question, prompt: `On your question "${question}": ${answer}` }, context, launcherFor(context));
};
