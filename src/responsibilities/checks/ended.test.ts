import { afterEach, describe, expect, test } from 'bun:test';
import { FILES, FOLDERS } from '@/config';
import type { EndedPr } from '@/github/ended';
import { readNotes, updateNotes, type Note } from '@/notes/ledger';
import { openNotes } from '@/notes/rules';
import { readProposalLedger, updateProposals, type Proposal } from '@/proposals/ledger';
import { tasksSection } from '@/responsibilities/tasks';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { clearEnded } from './ended';
import { savedReviews } from './saved-reviews';

const NOW = new Date('2026-12-16T12:00:00Z');
const WRITTEN = '2026-12-15T10:00:00+08:00';
const merged = (number: number, at = '2026-12-16T11:12:00Z', repo = 'acme/web'): EndedPr => ({ repo, number, merged: true, at });

const card = (id: string, fields: Partial<Proposal>): Proposal => ({
  id,
  source: 'task:en-001',
  responsibility: '',
  title: 'Do it',
  trigger: '',
  quote: '',
  detail: '',
  reach: '',
  estimate: '',
  due: '',
  prompt: 'Do it.',
  folder: '',
  workspace: '',
  createdAt: WRITTEN,
  state: 'waiting',
  laterUntil: '',
  decidedAt: '',
  ...fields
});

const note = (id: string, fields: Partial<Note>): Note => ({
  id,
  at: WRITTEN,
  source: 'task:en-001',
  lens: 'waiting',
  title: 'A finding',
  body: '',
  sources: [],
  next: '',
  state: 'waiting',
  decidedAt: '',
  laterUntil: '',
  folder: '',
  workspace: '',
  ...fields
});

const clearing = (proposals: Proposal[], ended: readonly EndedPr[], notes: Note[] = []) => {
  updateProposals(() => ({ next: { proposals }, result: undefined }));
  updateNotes(() => ({ next: { notes }, result: undefined }));
  clearEnded(ended, NOW);
  return {
    cards: readProposalLedger().proposals.filter(({ state }) => state === 'waiting').map(({ id }) => id),
    notes: openNotes(readNotes(), NOW).map(({ id }) => id)
  };
};

const REVIEWS = resolve(FOLDERS.REPORTS, 'reviews');

afterEach(() => {
  rmSync(FILES.PROPOSALS, { force: true });
  rmSync(FILES.NOTES, { force: true });
  rmSync(REVIEWS, { recursive: true, force: true });
});

describe('clearing what an ended pull request leaves behind', () => {
  test('a card keyed by the pull request goes, whoever made it; one keyed by another, or about none, stays', () => {
    const cards = [
      card('ended', { source: 'gh:Acme/Web#12' }),
      card('later', { source: 'gh:acme/web#12', laterUntil: '2026-12-17T08:00:00+08:00' }),
      card('longer', { source: 'gh:acme/web#123' }),
      card('elsewhere', { source: 'gh:acme/api#12' }),
      card('task', {})
    ];
    expect(clearing(cards, [merged(12)]).cards).toEqual(['longer', 'elsewhere', 'task']);
  });

  test('a card keyed by its task goes by the pull request it names; one that only mentions it in its title stays', () => {
    const cards = [
      card('ship', { title: 'Get fix #12 ready to ship', pr: 'acme/web#12' }),
      card('note', { title: 'Write the rollout note for #12' })
    ];
    expect(clearing(cards, [merged(12)]).cards).toEqual(['note']);
  });

  test('a message written after the merge already knew, so it stays', () => {
    const before = merged(12, '2026-12-14T00:00:00Z');
    const about = { source: 'gh:acme/web#12' };
    expect(clearing([card('after', about)], [before], [note('after', about)])).toEqual({ cards: ['after'], notes: ['after'] });
  });

  test('a note keyed by the pull request goes', () => {
    const notes = [note('about', { source: 'gh:acme/web#12' }), note('elsewhere', { source: 'gh:acme/api#12' })];
    expect(clearing([], [merged(12)], notes).notes).toEqual(['elsewhere']);
  });

  test('the tasks job is told which of its cards went and why, so it never proposes the same one again', () => {
    const ship = { responsibility: 'tasks', source: 'tasks:en-069-ship', title: 'Ship fix #12', pr: 'acme/web#12' };
    clearing([card('ship', ship)], [merged(12)]);
    expect(tasksSection(NOW, WRITTEN)).toMatch(/- Ship fix #12 \(tasks:en-069-ship\): acme\/web#12 merged 2026-12-1\dT\d\d:12/);
    clearing([card('kept', { responsibility: 'tasks' })], [merged(12)]);
    expect(tasksSection(NOW, WRITTEN)).not.toContain('retired');
  });
});

test('the saved reports are the full reviews, the catch-ups and the replies, never another report', () => {
  mkdirSync(REVIEWS, { recursive: true });
  const save = (name: string, mode: string, head = '6a0b39c9e', status = 'findings') =>
    writeFileSync(
      resolve(REVIEWS, name),
      `---\ntitle: "x"\ncreated: 2026-12-16T14:37:00+08:00\nstatus: ${status}\npr: 921\nhead: ${head}\nmode: ${mode}\n---\n# x\n`
    );
  save('2026-12-16-1437-pr-921-topic.md', 'review');
  save('2026-12-16-1500-pr-921-catch-up.md', 'catch-up', '477bd78', 'clean');
  save('2026-12-16-1501-pr-921-replies.md', 'reply');
  save('2026-12-16-1502-github-sweep.md', 'review');
  save('2026-12-16-1503-pr-921-broken.md', 'review', 'null');
  expect(savedReviews()).toEqual([
    { mode: 'review', pr: 921, head: '6a0b39c9e', at: '2026-12-16T14:37:00+08:00', clean: false },
    { mode: 'catch-up', pr: 921, head: '477bd78', at: '2026-12-16T14:37:00+08:00', clean: true },
    { mode: 'reply', pr: 921, head: '6a0b39c9e', at: '2026-12-16T14:37:00+08:00', clean: false }
  ]);
});
