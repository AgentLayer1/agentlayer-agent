import { FOLDERS } from '@/config';
import { readRunner } from '@/heartbeat/view';
import { claudeSessionsOf, type HostSession } from '@/hosts/sessions';
import { mayBeOpen } from '@/live/live';
import { DOES, YES, type AnswerOption } from '@/proposals/question';
import type { ProposalInput } from '@/proposals/rules';
import { questionLeft } from '@/sessions/question-left';
import { countOf } from '@/shared/utils';
import type { CheckResult } from './run';

const HOUR_MS = 60 * 60_000;
// A session quiet this long has been walked away from; sooner, its question is still in front of the operator.
const LEFT_MS = 3 * HOUR_MS;
// Past this the answer no longer fits what the session knew.
const LAPSED_MS = 3 * 24 * HOUR_MS;
const CARDS_MAX = 5;

const LEAVE_IT: AnswerOption = { label: 'No, leave it', does: DOES.note };
// What a bare yes can answer: an offer of the agent's own next step. Anything else gets the operator's own words, since a
// yes to "Can you share the log?" says nothing.
const TAKES_YES = /^(?:(?:do you )?want me to|would you like me to|shall i|should i|may i|ok(?:ay)? (?:to|if i)|ready for me to|proceed)\b(?!.*(?:\bor\b|\s\/\s))/i;

/** One card per session left on a question. No option is recommended: nobody has read the matter to choose one. */
export const looseEnds = (sessions: readonly HostSession[], runner: string | null, now: Date): ProposalInput[] =>
  sessions
    .filter(({ id, lastActive }) => id !== runner && now.getTime() - lastActive >= LEFT_MS && now.getTime() - lastActive < LAPSED_MS)
    .toSorted((first, second) => second.lastActive - first.lastActive)
    .flatMap((session): ProposalInput[] => {
      const left = questionLeft(session);
      return left
        ? [
            {
              source: `loose-ends:${session.id}:${left.turn}`,
              title: left.question,
              trigger: `${session.title || 'A session'} ended on this and nobody answered`,
              quote: '',
              detail: left.context,
              reach: 'Your answer opens that session again, as your next message there.',
              estimate: '1m',
              due: '',
              folder: FOLDERS.HOME,
              prompt: '',
              question: {
                options: [...(TAKES_YES.test(left.question) && !left.hasChoices ? [{ label: YES, does: DOES.reply }] : []), LEAVE_IT],
                asker: { session: session.id, turn: left.turn }
              }
            }
          ]
        : [];
    })
    .slice(0, CARDS_MAX);

/**
 * One card per closed Claude Code session of this home left on a question for three hours. One that may still be open is
 * the terminal's to show. An answer given in the session, or a new prompt there, retires its card at the next look.
 */
export const checkLooseEnds = async (now: Date = new Date()): Promise<CheckResult> => {
  const sessions = claudeSessionsOf(FOLDERS.HOME, { since: now.getTime() - LAPSED_MS }).filter(({ id }) => !mayBeOpen('claude', id));
  const post = looseEnds(sessions, readRunner()?.session ?? null, now);
  return { note: `${countOf(post.length, 'session')} left on a question, of ${sessions.length} in three days`, post, looked: true };
};
