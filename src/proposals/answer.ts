import { decideMessage } from '@/messages/decide';
import { taskIdOf } from '@/messages/subject';
import { deliver, type AnswerContext } from '@/sessions/deliver';
import { ACTION_STATUS, type ActionResult } from '@/shared/activity';
import { appendThread, closeTask } from '@/tasks/mutate';
import { withDashboardBatch } from '@/tasks/dashboard';
import { findTaskById } from '@/tasks/scan';
import { isClosed } from '@/work/views';
import { proposalMessages } from './kind';
import { ledgerProblem, updateProposals, type Proposal } from './ledger';
import { DOES, type Asker, type Reply } from './question';
import { answerAmong, decide, withCard } from './rules';

const failed = (line: string): ActionResult => ({ status: ACTION_STATUS.failed, line });

// The task gets the question with the answer, so whoever reads it later, a job included, knows what was said to what.
const keepOnTask = ({ source, title }: Proposal, answer: string, closes: boolean): string => {
  const id = taskIdOf(source);
  const task = id ? findTaskById(id) : null;
  if (!task) {
    if (closes) {
      throw new Error(`there is no task ${id || source} to close`);
    }
    return id ? ` ${id} is gone, so only the card has it.` : '';
  }
  withDashboardBatch(() => {
    appendThread(id, 'me', `Answered from the inbox. ${title} → ${answer}`, 'quote');
    if (closes && !isClosed(task.frontmatter.status)) {
      closeTask(id);
    }
  });
  return closes ? ` ${id} is closed.` : ` Noted on ${id}.`;
};

// Start on an answer: both are saved in one write, so a session that can't open leaves the card as it was.
const startingOn = (item: Proposal, before: Proposal): typeof proposalMessages => ({
  ...proposalMessages,
  decide: (ledger, id, choice, now) => {
    const waiting = ledger.proposals.some((proposal) => proposal.id === id && proposal.state === 'waiting');
    return decide(waiting ? withCard(ledger, item) : ledger, id, choice, now);
  },
  reopen: (ledger) => withCard(ledger, before)
});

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
    return decideMessage(startingOn(item, before), id, 'start', context) ?? failed(`Nothing waits with the id ${id}.`);
  }
  const putBack = (): void => updateProposals((ledger) => ({ next: withCard(ledger, before), result: undefined }));
  const words = item.answer?.words ?? '';
  const asker = item.question?.asker;
  try {
    if (asker && (!option || option.does === DOES.reply)) {
      const told = tellAsker(asker, item, words, context);
      if (told.status === ACTION_STATUS.requested) {
        putBack();
      }
      return told;
    }
    const kept = keepOnTask(item, words, option?.does === DOES.close);
    const again = option?.does === DOES.again ? ' It asks again on its day.' : '';
    return { status: ACTION_STATUS.applied, line: `Answered: ${words}.${kept}${again}` };
  } catch (error) {
    putBack();
    return failed(`Your answer didn't go through: ${error instanceof Error ? error.message : String(error)}. The card is back.`);
  }
};
