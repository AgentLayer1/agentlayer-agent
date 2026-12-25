import { taskIdOf } from '@/messages/subject';
import { todayDate } from '@/shared/date';
import { readTasks } from '@/work/build';
import { isClosed, isPressing } from '@/work/views';
import type { TaskOf } from './rules';

/**
 * The task behind each card's source key, read once from the task files; undefined for a source that names none.
 */
export const cardTasks = (now: Date): TaskOf => {
  const today = todayDate(now);
  const byId = new Map(readTasks().tasks.map((task) => [task.id.toLowerCase(), task]));
  return (source) => {
    const task = byId.get(taskIdOf(source));
    return task
      ? {
          id: task.id,
          isClosed: isClosed(task.status),
          isPressing: isPressing(task, today),
          updated: task.updated
        }
      : undefined;
  };
};
