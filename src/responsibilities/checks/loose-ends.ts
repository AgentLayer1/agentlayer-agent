import { FOLDERS } from '@/config';
import { readRunner } from '@/heartbeat/view';
import { isLaunchedIn, readSessions, type HostSession } from '@/hosts/sessions';
import { DOES, GO_AHEAD, type AnswerOption } from '@/proposals/question';
import type { ProposalInput } from '@/proposals/rules';
import { questionLeft } from '@/sessions/question-left';
import { isInside } from '@/shared/paths';
import { countOf } from '@/shared/utils';
import type { CheckResult } from './run';

const HOUR_MS = 60 * 60_000;
// A session quiet this long has been walked away from; sooner, its question is still in front of the operator.
const LEFT_MS = 3 * HOUR_MS;
// Past this the answer no longer fits what the session knew.
const LAPSED_MS = 3 * 24 * HOUR_MS;
const CARDS_MAX = 5;

const LEAVE_IT: AnswerOption = { label: 'No, leave it', does: DOES.note };
// What a yes can answer: "Want me to push it?", never "Which one?" or "Push it or wait?".
const TAKES_YES = /^(?:want|shall|should|may|can|could|would|do|does|did|is|are|ready|ok|okay)\b(?!.*\bor\b)/i;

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
              reach: 'Your answer goes to that session as your next message there.',
              estimate: '1m',
              due: '',
              folder: FOLDERS.HOME,
              prompt: '',
              question: {
                options: [...(TAKES_YES.test(left.question) && !left.hasChoices ? [{ label: GO_AHEAD, does: DOES.reply }] : []), LEAVE_IT],
                asker: { session: session.id, turn: left.turn }
              }
            }
          ]
        : [];
    })
    .slice(0, CARDS_MAX);

// Started in the home itself and still in it: a folder beside it can be another agent's, and a session started in any
// other opens again only from there.
const isOurs = ({ file, cwd }: HostSession): boolean =>
  isLaunchedIn(file, FOLDERS.HOME) && cwd !== null && isInside(cwd, FOLDERS.HOME);

/**
 * One card per Claude Code session of this home left on a question for three hours. An answer given in the session, or a
 * new prompt there, retires its card at the next look.
 */
export const checkLooseEnds = async (now: Date = new Date()): Promise<CheckResult> => {
  const sessions = readSessions({ since: now.getTime() - LAPSED_MS, scopes: [FOLDERS.HOME], hosts: ['claude'] }).filter(isOurs);
  const post = looseEnds(sessions, readRunner()?.session ?? null, now);
  return { note: `${countOf(post.length, 'session')} left on a question, of ${sessions.length} in three days`, post, looked: true };
};
