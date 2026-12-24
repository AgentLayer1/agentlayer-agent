import { taskIdOf } from '@/proposals/card-tasks';

// A pull request that opens a part of a card's key: `gh:acme/app#12`, `review:acme/app#12@abc1234:`.
const PR_SOURCE = /(?:^|:)([\w.-]+\/[\w.-]+#\d+)/;

/**
 * What each card or note is about: the task its key holds, when `tasks` has one, else its pull request; '' with neither.
 */
export const subjectsIn = (tasks: readonly { readonly id: string }[]): ((item: { source: string; pr?: string }) => string) => {
  const ids = new Set(tasks.map(({ id }) => id.toLowerCase()));
  return ({ source, pr }) => {
    const id = taskIdOf(source);
    return ids.has(id) ? id : (PR_SOURCE.exec(source)?.[1] ?? pr ?? '').toLowerCase();
  };
};

/**
 * One item per subject, in the order given: its first proposal leads, else its first note, and the rest ride on it.
 */
export const bySubject = <Item extends { kind: 'proposal' | 'note'; about?: string }>(items: readonly Item[]): (Item & { also: Item[] })[] =>
  items.flatMap((item) => {
    const same = item.about ? items.filter(({ about }) => about === item.about) : [item];
    const lead = same.find(({ kind }) => kind === 'proposal') ?? same[0];
    return item === lead ? [{ ...item, also: same.filter((other) => other !== item) }] : [];
  });
