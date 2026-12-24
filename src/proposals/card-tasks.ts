import { localISO, nowISO, shiftDate, todayDate } from '@/shared/date';
import { readTasks } from '@/work/build';
import { isClosed } from '@/work/views';
import type { CardTask } from './rules';

const PRESSING_DAYS = 7;
const TASK_SOURCE = /^(?:tidy:)?task:([a-z]+-\d+)$/i;

/** The task a card's source names, '' when it names none. */
export const taskIdOf = (source: string): string => TASK_SOURCE.exec(source)?.[1]?.toLowerCase() ?? '';

interface TaskFacts extends CardTask {
  /**
   * When it last changed, for a card that expired before then: now while it presses, else the end of the day its file
   * says, since a file keeps only the day and a change on the day a card expired must count.
   */
  readonly changedAt: string;
}

/**
 * The task behind each card's source key, read once from the task files; undefined for a source that names none.
 */
export const cardTasks = (now: Date): ((source: string) => TaskFacts | undefined) => {
  const today = todayDate(now);
  const byId = new Map(readTasks().tasks.map((task) => [task.id.toLowerCase(), task]));
  return (source) => {
    const task = byId.get(taskIdOf(source));
    if (!task) {
      return undefined;
    }
    const isPressing = !isClosed(task.status) && task.due !== '' && task.due <= shiftDate(today, PRESSING_DAYS);
    return {
      isClosed: isClosed(task.status),
      isPressing,
      changedAt: isPressing ? nowISO(now) : task.updated ? localISO(task.updated, '23:59') : ''
    };
  };
};
