import { AGENT_SLUG } from '@/config';
import { appendThread, closeTask } from '@/tasks/mutate';
import { taskIdOf } from '@/messages/subject';
import { withDashboardBatch } from '@/tasks/dashboard';
import { findTaskById } from '@/tasks/scan';
import { isClosed } from '@/work/views';
import type { Proposal } from './ledger';

/** The task a close card is about, '' when its source names none. */
export const closingTask = (source: string): string => (source.startsWith('task:') ? taskIdOf(source) : '');

/**
 * Closes the task a card offered to close, once the operator pressed it, and records on the task what the card said
 * proved it finished. Says how it went; throws when the task is gone or won't close.
 */
export const closeFromCard = ({ source, trigger }: Pick<Proposal, 'source' | 'trigger'>): string => {
  const id = closingTask(source);
  const task = id ? findTaskById(id) : null;
  if (!task) {
    throw new Error(`No task ${id || source} to close.`);
  }
  if (isClosed(task.frontmatter.status)) {
    return `${id} was already closed.`;
  }
  withDashboardBatch(() => {
    closeTask(id);
    appendThread(id, AGENT_SLUG, `Closed by the operator from the inbox. What showed it finished: ${trigger}`, 'warning');
  });
  return `${id} is closed; reopen it from the task if that was wrong.`;
};
