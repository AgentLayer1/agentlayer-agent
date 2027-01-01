import { FOLDERS } from '@/config';
import { readRunner } from '@/heartbeat/view';
import { readSessions, type HostSession } from '@/hosts/sessions';
import { DOES, type AnswerOption } from '@/proposals/question';
import type { ProposalInput } from '@/proposals/rules';
import { stripMarkdown } from '@/shared/text';
import { countOf } from '@/shared/utils';
import { createHash } from 'node:crypto';
import type { CheckResult } from './run';

const HOUR_MS = 60 * 60_000;
// A session quiet this long has been walked away from; sooner, its question is still in front of the operator.
const LEFT_MS = 3 * HOUR_MS;
// Past this the answer no longer fits what the session knew.
const LAPSED_MS = 3 * 24 * HOUR_MS;
const CARDS_MAX = 5;
const TITLE_MAX = 160;
const CONTEXT_MAX = 400;

const OPTIONS: AnswerOption[] = [
  { label: 'Yes, go ahead', does: DOES.reply },
  { label: 'No, leave it', does: DOES.note }
];

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/**
 * The question a session ended on, with what led up to it; null when its last word is the operator's, or asks nothing.
 */
export const questionLeft = ({ turns }: Pick<HostSession, 'turns'>): { question: string; context: string } | null => {
  const last = turns.filter((turn) => !turn.background && !turn.injected).at(-1);
  if (last?.role !== 'assistant') {
    return null;
  }
  const paragraphs = last.text.trim().split(/\n\s*\n/);
  const closing = stripMarkdown(paragraphs.at(-1) ?? '').replace(/\s+/g, ' ').trim();
  if (!closing.endsWith('?')) {
    return null;
  }
  const sentences = closing.split(/(?<=[.!?:])\s+(?=\S)/);
  const before = sentences.slice(0, -1).join(' ') || stripMarkdown(paragraphs.at(-2) ?? '').replace(/\s+/g, ' ').trim();
  return { question: cut(sentences.at(-1) ?? closing, TITLE_MAX), context: cut(before, CONTEXT_MAX) };
};

/** The cards for the sessions left on a question, newest first. */
export const looseEnds = (sessions: readonly HostSession[], runner: string | null, now: Date): ProposalInput[] =>
  sessions
    .filter(({ id, lastActive }) => id !== runner && now.getTime() - lastActive >= LEFT_MS && now.getTime() - lastActive < LAPSED_MS)
    .toSorted((first, second) => second.lastActive - first.lastActive)
    .flatMap((session): ProposalInput[] => {
      const left = questionLeft(session);
      return left
        ? [
            {
              source: `loose-ends:${session.id}:${createHash('sha256').update(left.question).digest('hex').slice(0, 8)}`,
              title: left.question,
              trigger: `${session.title || 'A session'} ended on this and nobody answered`,
              quote: '',
              detail: left.context,
              reach: 'Your answer goes to that session as your next message there.',
              estimate: '1m',
              due: '',
              folder: FOLDERS.HOME,
              prompt: '',
              options: OPTIONS,
              pick: 1,
              session: session.id
            }
          ]
        : [];
    })
    .slice(0, CARDS_MAX);

/**
 * One card per Claude Code session of this home left on a question for three hours. An answer given in the session, or a
 * new prompt there, retires its card at the next look.
 */
export const checkLooseEnds = async (now: Date = new Date()): Promise<CheckResult> => {
  const sessions = readSessions({ since: now.getTime() - LAPSED_MS, scopes: [FOLDERS.HOME], hosts: ['claude'] });
  const post = looseEnds(sessions, readRunner()?.session ?? null, now);
  return { note: `${countOf(post.length, 'session')} left on a question, of ${sessions.length} in three days`, post, looked: true };
};
