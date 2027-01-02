import { decideMessage } from '@/messages/decide';
import { taskIdOf } from '@/messages/subject';
import { deliver, type AnswerContext } from '@/sessions/deliver';
import { ACTION_STATUS, type ActionResult } from '@/shared/activity';
import { messageOf } from '@/shared/utils';
import { appendThread, closeTask } from '@/tasks/mutate';
import { withDashboardBatch } from '@/tasks/dashboard';
import { findTaskById } from '@/tasks/scan';
import { isClosed } from '@/work/views';
import { proposalMessages } from './kind';
import { ledgerProblem, updateProposals, type Proposal } from './ledger';
import { DOES, type Asker, type GivenAnswer, type Reply } from './question';
import { answerAmong, exchange, withCard } from './rules';

const failed = (line: string): ActionResult => ({ status: ACTION_STATUS.failed, line });

// The task gets the question with the answer, so whoever reads it later, a job included, knows what was said to what.
const keepOnTask = ({ source, title }: Proposal, answer: GivenAnswer, closes: boolean): string => {
  const id = taskIdOf(source);
  const task = id ? findTaskById(id) : null;
  if (!task) {
    if (closes) {
      throw new Error(`there is no task ${id || source} to close`);
    }
    return id ? ` ${id} is gone, so only the card has it.` : '';
  }
  withDashboardBatch(() => {
    appendThread(id, 'me', `Answered from the inbox: ${exchange(title, answer)}`, 'quote');
    if (closes && !isClosed(task.frontmatter.status)) {
      closeTask(id);
    }
  });
  return closes ? ` ${id} is closed.` : ` Noted on ${id}.`;
};

// Starts the card's session, told the answer. The card holds the answer only once the session is open, so no job ever
// reads one that came to nothing.
const startOn = (id: string, answer: Proposal['answer'], context: AnswerContext): ActionResult => {
  const told: typeof proposalMessages = { ...proposalMessages, prompt: (card) => proposalMessages.prompt({ ...card, answer }) };
  const started = decideMessage(told, id, 'start', context) ?? failed(`Nothing waits with the id ${id}.`);
  if (started.status === ACTION_STATUS.applied) {
    updateProposals((ledger) => ({
      next: { ...ledger, proposals: ledger.proposals.map((card) => (card.id === id ? { ...card, answer } : card)) },
      result: undefined
    }));
  }
  return started;
};

const tellAsker = (asker: Asker, { title }: Proposal, answer: string, context: AnswerContext): ActionResult => {
  const sent = deliver({ asker, question: title, answer }, context);
  if ('where' in sent) {
    return { status: ACTION_STATUS.applied, line: `Answered: ${answer}. ${sent.where}` };
  }
  if ('movedOn' in sent) {
    return { status: ACTION_STATUS.unchanged, line: 'That session has moved on since it asked, so nothing was sent.' };
  }
  if ('manual' in sent) {
    return { status: ACTION_STATUS.requested, line: `The card is still waiting. Run this to answer it: ${sent.manual}` };
  }
  throw new Error(sent.error);
};

/**
 * Answers a card's question and does what the chosen option says. The answer is saved under the deck's lock first, so a
 * second press changes nothing, and the card is put back when what it does fails.
 */
export const answerCard = (id: string, reply: Reply, context: AnswerContext): ActionResult => {
  const problem = ledgerProblem();
  if (problem) {
    return failed(problem);
  }
  const result = updateProposals((ledger) => {
    const answered = answerAmong(ledger, id, reply, context.now);
    const isSaved = answered.outcome === 'answered' && answered.option?.does !== DOES.session;
    return { next: isSaved ? answered.ledger : ledger, result: answered };
  });
  if (result.outcome === 'unknown') {
    return { status: ACTION_STATUS.unchanged, line: `Nothing waits with the id ${id}.` };
  }
  if (result.outcome === 'already') {
    const { title, state } = result.item;
    return { status: ACTION_STATUS.unchanged, line: state === 'waiting' ? `${title} You answered that, and it asks again on its day.` : `${title} Already ${state}.` };
  }
  if (result.outcome === 'refused') {
    return failed(result.reason);
  }
  const { item, before, option } = result;
  if (option?.does === DOES.session) {
    return startOn(id, item.answer, context);
  }
  const putBack = (): void => updateProposals((ledger) => ({ next: withCard(ledger, before), result: undefined }));
  const { answer } = item;
  const asker = item.question?.asker;
  try {
    if (asker && (!option || option.does === DOES.reply)) {
      const told = tellAsker(asker, item, answer.words, context);
      if (told.status === ACTION_STATUS.requested) {
        putBack();
      }
      return told;
    }
    const kept = keepOnTask(item, answer, option?.does === DOES.close);
    const again = option?.does === DOES.again ? ' It asks again on its day.' : '';
    return { status: ACTION_STATUS.applied, line: `Answered: ${answer.words}.${kept}${again}` };
  } catch (error) {
    putBack();
    return failed(`Your answer didn't go through: ${messageOf(error)}. The card is back.`);
  }
};
