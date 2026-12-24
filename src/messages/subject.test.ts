import { expect, test } from 'bun:test';
import { bySubject, subjectsIn } from './subject';

const aboutOf = subjectsIn([{ id: 'ab-012' }]);

test('a card is about the task its key holds when there is one, else its pull request, else nothing', () => {
  const about = (source: string, pr?: string) => aboutOf({ source, pr });
  expect(['task:ab-012', 'task:ab-012:send', 'tasks:ab-012-late', 'tidy:task:AB-012'].map((source) => about(source))).toEqual(Array(4).fill('ab-012'));
  expect(['gh:Acme/App#7', 'review:acme/app#7@abc1234:unsent'].map((source) => about(source))).toEqual(['acme/app#7', 'acme/app#7']);
  expect(about('tasks:ship-it', 'Acme/app#7'), 'the pull request it names').toBe('acme/app#7');
  expect(about('task:ab-012', 'acme/app#7'), 'its task first').toBe('ab-012');
  expect(['task:ab-999', 'sync', 'run:brief-1', 'site:docs-tone'].map((source) => about(source))).toEqual(['', '', '', '']);
});

test('what shares a subject is one item, its newest proposal leading a newer note; the rest stay as they were', () => {
  const item = (id: string, kind: 'proposal' | 'note', about = '') => ({ id, kind, about });
  const items = [item('n-2', 'note', 'ab-012'), item('p-9', 'proposal'), item('p-3', 'proposal', 'ab-012'), item('p-1', 'proposal', 'ab-012'), item('n-7', 'note')];
  expect(bySubject(items).map(({ id, also }) => [id, also.map((other) => other.id)])).toEqual([
    ['p-9', []],
    ['p-3', ['n-2', 'p-1']],
    ['n-7', []]
  ]);
  expect(bySubject([item('n-2', 'note', 'x'), item('n-1', 'note', 'x')]).map(({ id }) => id), 'notes alone: the newest').toEqual(['n-2']);
});
