import { afterEach, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { FILES } from '@/config';
import { readActivity, recordActivity } from './activity';

afterEach(() => rmSync(FILES.ACTIVITY, { force: true }));

test('keeps the newest five actions, newest first, refusals included', () => {
  ['a', 'b', 'c', 'd', 'e', 'f'].forEach((target, index) =>
    recordActivity(
      { verb: 'later', target, status: index === 5 ? 'failed' : 'applied', line: `Later: ${target}` },
      new Date(Date.UTC(2026, 11, 12, 9, index))
    )
  );
  const kept = readActivity();
  expect(kept.map(({ target }) => target)).toEqual(['f', 'e', 'd', 'c', 'b']);
  expect(kept[0]).toMatchObject({ status: 'failed', line: 'Later: f', at: '2026-12-12T09:05:00.000Z' });
});

test('reads nothing before the first action, and the one action after', () => {
  expect(readActivity()).toEqual([]);
  recordActivity({ verb: 'run', target: 'ada-reviews', status: 'requested', line: 'Run requested · Ada reviews' });
  expect(readActivity()).toHaveLength(1);
});
