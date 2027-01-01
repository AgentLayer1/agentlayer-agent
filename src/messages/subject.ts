import { TASK_REF } from '@/tasks/prefix';

// An id that opens a part of the key, whatever words come before or after it: `task:ab-012`, `task:ab-012:send`,
// `tasks:ab-012-late-reports`.
const TASK_SOURCE = new RegExp(`:(${TASK_REF})(?!\\w)`, 'i');

/** The task id a card's or note's key holds, '' when it holds none. Whether such a task exists is the reader's to check. */
export const taskIdOf = (source: string): string => TASK_SOURCE.exec(source)?.[1]?.toLowerCase() ?? '';

// A pull request that opens a part of a card's key: `gh:acme/app#12`, `review:acme/app#12@abc1234:`.
const PR_SOURCE = /(?:^|:)([\w.-]+\/[\w.-]+#\d+)/;

/** What a card or note is about, '' when it is about nothing the inbox groups by. */
export type SubjectOf = (item: { source: string; pr?: string }) => string;

/**
 * What each card or note is about: the task its key holds, when `tasks` has one, else its pull request; '' with neither.
 */
export const subjectsIn = (tasks: readonly { readonly id: string }[]): SubjectOf => {
  const ids = new Set(tasks.map(({ id }) => id.toLowerCase()));
  return ({ source, pr }) => {
    const id = taskIdOf(source);
    return ids.has(id) ? id : (PR_SOURCE.exec(source)?.[1] ?? pr ?? '').toLowerCase();
  };
};

/**
 * One item per subject, in the order given: a card that asks something leads, else its first proposal, else its first
 * note, and the rest ride on it.
 */
export const bySubject = <Item extends { kind: 'proposal' | 'note'; about?: string; options?: readonly unknown[] }>(items: readonly Item[]): (Item & { also: Item[] })[] =>
  items.flatMap((item) => {
    const same = item.about ? items.filter(({ about }) => about === item.about) : [item];
    const lead = same.find(({ options }) => options) ?? same.find(({ kind }) => kind === 'proposal') ?? same[0];
    return item === lead ? [{ ...item, also: same.filter((other) => other !== item) }] : [];
  });
