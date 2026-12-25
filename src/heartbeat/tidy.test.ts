import { expect, mock, test } from 'bun:test';
import { FILES } from '@/config';
import { readProposalLedger, type Proposal } from '@/proposals/ledger';
import { LIMITS, SOURCE_PATTERN } from '@/proposals/rules';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addBrainCards, pickTidy, tidySource } from './tidy';

const line = (kind: string, hash: string, text: string) => ({
  key: `quality:${kind}:${hash}`,
  hash,
  file: 'knowledge/memory/index.md',
  line: 7,
  text
});

const audit = {
  tasks: {
    stale: [
      { key: 'task:ac-002', hash: '', id: 'ac-002', title: 'Live but quiet', updated: '2026-09-01', dormant: false },
      { key: 'task:ac-001', hash: '', id: 'ac-001', title: 'Old idea', updated: '2026-08-01', dormant: true }
    ]
  },
  surfaces: { broken: [] },
  quality: {
    closedRefs: [{ ...line('closed', 'aaa', '- Shipping ac-009 next'), ids: ['ac-009'] }],
    duplicates: [{ ...line('duplicate', 'bbb', '- The same fact'), with: { file: 'AGENTS.md', line: 12 } }],
    heartbeatNoise: []
  }
};

const proposal = (source: string, state: Proposal['state']): Proposal => ({
  id: `p-${source}`,
  source,
  responsibility: '',
  title: 't',
  trigger: 't',
  quote: '',
  detail: 'd',
  reach: 'r',
  estimate: '5m',
  due: '',
  prompt: 'p',
  folder: '',
  createdAt: '2026-11-30T10:00:00+08:00',
  state,
  laterUntil: '',
  decidedAt: state === 'waiting' ? '' : '2026-11-30T11:00:00+08:00'
});

test('the worst item comes first: a line about finished work, then a line said twice, then a dormant task', () => {
  const first = pickTidy([], () => audit);
  expect(first?.source).toBe('tidy:quality:closed:aaa');
  expect(first?.trigger).toContain('ac-009 as live');
  expect(first?.prompt).toContain('key `quality:closed:aaa`, hash `aaa`');
  const second = pickTidy([proposal('tidy:quality:closed:aaa', 'started')], () => audit);
  expect(second?.source).toBe('tidy:quality:duplicate:bbb');
  const third = pickTidy(
    [proposal('tidy:quality:closed:aaa', 'started'), proposal('tidy:quality:duplicate:bbb', 'dismissed')],
    () => audit
  );
  expect(third?.title, 'a stale task someone still mentions is left alone').toBe('Close, park or keep ac-001');
});

test('one tidy card at a time, and a retired one can come back', () => {
  const counted = mock(() => audit);
  expect(pickTidy([proposal('tidy:quality:duplicate:bbb', 'waiting')], counted)).toBeNull();
  expect(counted, 'a waiting card skips the audit').not.toHaveBeenCalled();
  expect(pickTidy([proposal('tidy:quality:closed:aaa', 'retired')], () => audit)?.source).toBe(
    'tidy:quality:closed:aaa'
  );
  expect(pickTidy([proposal('task:ac-001', 'waiting')], () => audit)?.source, 'other cards never block it').toBe(
    'tidy:quality:closed:aaa'
  );
});

test('a dormant task with a card waiting, whoever posted it, gets no second one', () => {
  const dormant = { ...audit, quality: { closedRefs: [], duplicates: [], heartbeatNoise: [] } };
  expect(pickTidy([], () => dormant)?.source).toBe('tidy:task:ac-001');
  expect(pickTidy([proposal('task:ac-001:send', 'waiting')], () => dormant)).toBeNull();
  expect(pickTidy([proposal('task:ac-001:send', 'dismissed')], () => dormant)?.source).toBe('tidy:task:ac-001');
});

test("a long task title is cut to the proposals tool's trigger limit", () => {
  const long = { ...audit.tasks.stale[1], title: 'x'.repeat(300) };
  const clean = { ...audit, tasks: { stale: [long] }, quality: { closedRefs: [], duplicates: [], heartbeatNoise: [] } };
  expect(pickTidy([], () => clean)?.trigger.length).toBe(LIMITS.trigger);
});

test('nothing to tidy, or an audit that did not run, offers nothing', () => {
  const clean = { ...audit, tasks: { stale: [] }, quality: { closedRefs: [], duplicates: [], heartbeatNoise: [] } };
  expect(pickTidy([], () => clean)).toBeNull();
  expect(pickTidy([], () => null)).toBeNull();
  expect(pickTidy([], () => ({ tasks: 'nope' }))).toBeNull();
});

test('an audit key becomes a source key the proposals tool accepts', () => {
  const source = tidySource('memory:Active Threads:abc123');
  expect(source).toBe('tidy:memory:active-threads:abc123');
  expect(source).toMatch(SOURCE_PATTERN);
  expect(tidySource(`pin:reports/pinned.md#${'x'.repeat(200)}`).length).toBe(LIMITS.source);
});

test("the brain audit runs before the deck's lease is taken, and its card lands in the deck", () => {
  const saved = process.env.AGENT_HOME;
  const home = mkdtempSync(join(tmpdir(), 'tidy-lease-'));
  process.env.AGENT_HOME = home;
  try {
    const leased: boolean[] = [];
    const added = addBrainCards(new Date('2026-12-10T05:00:00Z'), () => {
      leased.push(existsSync(`${FILES.PROPOSALS}.lock`));
      return audit;
    });
    expect(leased).toEqual([false]);
    expect(added.added).toContain('Fix a loaded line about finished work');
    expect(readProposalLedger().proposals.map(({ source }) => source)).toContain('tidy:quality:closed:aaa');
  } finally {
    process.env.AGENT_HOME = saved;
    rmSync(home, { recursive: true, force: true });
  }
});
