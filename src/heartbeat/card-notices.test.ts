import { expect, test } from 'bun:test';
import type { Proposal } from '@/proposals/ledger';
import { EMPTY_BOOK, type JobBook } from '@/responsibilities/ledger';
import type { ResponsibilityState, Run } from '@/responsibilities/rules';
import { cardNotices } from './card-notices';

const NOW = Date.parse('2026-12-27T09:10:00Z');
const STARTED = '2026-12-27T09:00:00Z';

const card = (title: string, fields: Partial<Proposal> = {}): Proposal => ({
  id: title, source: `task:${title}`, responsibility: 'tasks', title, trigger: '', quote: '', detail: '', reach: '', estimate: '', due: '',
  prompt: '', folder: '', createdAt: '2026-12-27T09:05:00Z', state: 'waiting', laterUntil: '', decidedAt: '', ...fields
});

const state = (fields: Partial<ResponsibilityState>): ResponsibilityState => ({ ...({ state: 'idle', history: [], runsToday: 0, day: '' } as unknown as ResponsibilityState), ...fields });
const book = (tasks: Partial<ResponsibilityState>): JobBook => ({ ...EMPTY_BOOK, jobs: { tasks: state(tasks) } });
const running = book({ run: { id: 'r-1', startedAt: STARTED } as unknown as Run });
const ended = book({ history: [{ runId: 'r-1', at: STARTED, outcome: 'changed', line: '' }] });
const notices = (proposals: Proposal[], fields: Partial<Parameters<typeof cardNotices>[0]> = {}) =>
  cardNotices({ before: running, after: ended, alerted: new Set(), proposals, nowMs: NOW, ...fields });

test('a run that ends with new cards gets one notice naming them', () => {
  expect(notices([card('Reply to Ada'), card('Fix the build')])).toEqual([{ title: '2 proposals', body: 'Reply to Ada; Fix the build' }]);
  expect(notices([card('Reply to Ada')])).toEqual([{ title: 'Proposal', body: 'Reply to Ada' }]);
});

test('nothing for older cards, another job’s, one put off or decided, a run still going, or a job that already spoke', () => {
  const old = card('old', { createdAt: '2026-12-27T08:00:00Z' });
  const other = card('other', { responsibility: 'prep' });
  const later = card('later', { laterUntil: '2026-12-28T00:00:00Z' });
  expect(notices([old, other, later, card('done', { state: 'started' })])).toEqual([]);
  expect(notices([card('Reply to Ada')], { after: running })).toEqual([]);
  expect(notices([card('Reply to Ada')], { alerted: new Set(['tasks']) })).toEqual([]);
});
