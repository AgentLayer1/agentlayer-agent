import { localISO, shiftDate, todayDate } from '@/shared/date';
import { TASK_REF } from '@/tasks/prefix';
import { readTasks } from '@/work/build';
import { isClosed, isPressing } from '@/work/views';
import type { CardTask } from './rules';

const TASK_SOURCE = new RegExp(`^(?:tidy:)?task:(${TASK_REF})$`, 'i');

/** The task a card's source names, '' when it names none. */
export const taskIdOf = (source: string): string => TASK_SOURCE.exec(source)?.[1]?.toLowerCase() ?? '';

/**
 * The task behind each card's source key, read once from the task files; undefined for a source that names none.
 */
export const cardTasks = (now: Date): ((source: string) => CardTask | undefined) => {
  const today = todayDate(now);
  const byId = new Map(readTasks().tasks.map((task) => [task.id.toLowerCase(), task]));
  return (source) => {
    const task = byId.get(taskIdOf(source));
    return task
      ? {
          isClosed: isClosed(task.status),
          isPressing: isPressing(task, today),
          changedAt: task.updated && localISO(shiftDate(task.updated, 1), '00:00')
        }
      : undefined;
  };
};
