import { decideMessage } from '@/messages/decide';
import { taskIdOf } from '@/messages/subject';
import { deliver } from '@/sessions/deliver';
import type { StartContext } from '@/sessions/launch';
import { ACTION_STATUS, type ActionResult } from '@/shared/activity';
import { appendThread, closeTask } from '@/tasks/mutate';
import { withDashboardBatch } from '@/tasks/dashboard';
import { findTaskById } from '@/tasks/scan';
import { isClosed } from '@/work/views';
import { proposalMessages } from './kind';
import { ledgerProblem, updateProposals, type Proposal } from './ledger';
import { DOES, type Reply } from './question';
import { answerAmong, unanswer } from './rules';

const failed = (line: string): ActionResult => ({ status: ACTION_STATUS.failed, line });

// The task gets the question with the answer, so whoever reads it later, a job included, knows what was said to what.
const keepOnTask = ({ source, title, answer }: Proposal, closes: boolean): string => {
  const id = taskIdOf(source);
  const task = id ? findTaskById(id) : null;
  if (!task) {
    if (closes) {
      throw new Error(`there is no task ${id || source} to close`);
    }
    return '';
  }
  withDashboardBatch(() => {
    appendThread(id, 'me', `Answered from the inbox. ${title} → ${answer}`, 'quote');
    if (closes && !isClosed(task.frontmatter.status)) {
      closeTask(id);
    }
  });
  return closes ? ` ${id} is closed.` : ` Noted on ${id}.`;
};

/**
 * Answers a card's question and does what the chosen option says. The answer is saved under the deck's lock first, so a
 * second press changes nothing, and the card is put back when what it does fails.
 */
export const answerCard = (id: string, reply: Reply, context: StartContext): ActionResult => {
  const problem = ledgerProblem();
  if (problem) {
    return failed(problem);
  }
  const result = updateProposals((ledger) => {
    const answered = answerAmong(ledger, id, reply, context.now);
    return { next: answered.outcome === 'answered' ? answered.ledger : ledger, result: answered };
  });
  if (result.outcome === 'unknown') {
    return { status: ACTION_STATUS.unchanged, line: `Nothing waits with the id ${id}.` };
  }
  if (result.outcome === 'already') {
    return { status: ACTION_STATUS.unchanged, line: `${result.item.title} Already ${result.item.state}.` };
  }
  if (result.outcome === 'refused') {
    return failed(result.reason);
  }
  const { item, before, option } = result;
  if (option?.does === DOES.session) {
    return decideMessage(proposalMessages, id, 'start', context) ?? failed(`Nothing waits with the id ${id}.`);
  }
  const { session, answer = '' } = item;
  if (session && (!option || option.does === DOES.reply)) {
    const sent = deliver({ id: session, question: item.title, answer }, context);
    if ('where' in sent) {
      return { status: ACTION_STATUS.applied, line: `Answered: ${answer}. ${sent.where}` };
    }
    if ('movedOn' in sent) {
      return { status: ACTION_STATUS.unchanged, line: "That session has moved on since it asked, so nothing was sent." };
    }
    updateProposals((ledger) => ({ next: unanswer(ledger, before), result: undefined }));
    return 'manual' in sent
      ? { status: ACTION_STATUS.requested, line: `The card is still waiting. Run this to answer it: ${sent.manual}` }
      : failed(`Your answer wasn't sent: ${sent.error}. The card is back.`);
  }
  try {
    const kept = keepOnTask(item, option?.does === DOES.close);
    const again = option?.does === DOES.again ? ' It asks again on the day.' : '';
    return { status: ACTION_STATUS.applied, line: `Answered: ${item.answer}.${kept}${again}` };
  } catch (error) {
    updateProposals((ledger) => ({ next: unanswer(ledger, before), result: undefined }));
    return failed(`Your answer wasn't kept: ${error instanceof Error ? error.message : String(error)}. The card is back.`);
  }
};
