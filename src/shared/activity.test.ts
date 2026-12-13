import { afterEach, beforeEach, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { FILES } from '@/config';
import { readActivity, recordActivity } from './activity';

// Other suites record actions into the same throwaway home, so each test starts from none.
beforeEach(() => rmSync(FILES.ACTIVITY, { force: true }));
afterEach(() => rmSync(FILES.ACTIVITY, { force: true }));

test("keeps each card's newest action for ten minutes, however many other cards were tapped, refusals included", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 12, 9, minute));
  ['a', 'b', 'c', 'd', 'e', 'f', 'a'].forEach((target, index) =>
    recordActivity({ verb: 'later', target, status: index === 5 ? 'failed' : 'applied', line: `Later: ${target} ${index}` }, at(index))
  );
  const kept = readActivity();
  expect(kept.map(({ target }) => target)).toEqual(['a', 'f', 'e', 'd', 'c', 'b']);
  expect(kept[0]).toMatchObject({ line: 'Later: a 6', at: '2026-12-12T09:06:00.000Z' });
  expect(kept[1]).toMatchObject({ status: 'failed', line: 'Later: f 5' });
  recordActivity({ verb: 'run', target: 'g', status: 'requested', line: 'Run requested · g' }, at(14));
  expect(readActivity().map(({ target }) => target), 'ten minutes old or more, gone').toEqual(['g', 'a', 'f']);
});

test('reads nothing before the first action, and the one action after', () => {
  expect(readActivity()).toEqual([]);
  recordActivity({ verb: 'run', target: 'ada-reviews', status: 'requested', line: 'Run requested · Ada reviews' });
  expect(readActivity()).toHaveLength(1);
});
