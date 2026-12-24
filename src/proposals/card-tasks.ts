import { todayDate } from '@/shared/date';
import { TASK_REF } from '@/tasks/prefix';
import { readTasks } from '@/work/build';
import { isClosed, isPressing } from '@/work/views';
import type { CardTask } from './rules';

// An id that opens a part of the key, whatever words come before or after it: `task:ab-012`, `task:ab-012:send`,
// `tasks:ab-012-late-reports`.
const TASK_SOURCE = new RegExp(`:(${TASK_REF})(?!\\w)`, 'i');

/** The task id a card's source holds, '' when it holds none. Whether such a task exists is the reader's to check. */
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
          updated: task.updated
        }
      : undefined;
  };
};
