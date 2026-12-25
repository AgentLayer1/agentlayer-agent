import { describe, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import type { Note, NoteLedger } from '@/notes/ledger';
import type { Proposal, ProposalLedger } from '@/proposals/ledger';
import { subjectsIn } from '@/messages/subject';
import { collectInbox, inboxCards } from './inbox';

const NOW = new Date('2026-06-11T10:00:00+08:00');

const proposal = (overrides: Partial<Proposal> = {}): Proposal => ({
  id: 'p-1',
  source: 'task:aa-001',
  responsibility: 'updates',
  title: 'Update the plugin',
  trigger: 'A new release is out',
  quote: '',
  detail: 'Runs the upgrade and stops.',
  reach: 'The home only.',
  estimate: '5m',
  due: '',
  prompt: 'Upgrade, then stop.',
  folder: '',
  createdAt: '2026-06-11T08:00:00+08:00',
  state: 'waiting',
  laterUntil: '',
  decidedAt: '',
  ...overrides
});

const note = (overrides: Partial<Note> = {}): Note => ({
  id: 'n-1',
  at: '2026-06-11T09:00:00+08:00',
  source: 'site:install-snippet',
  lens: 'drift',
  title: 'The install line changed',
  body: 'The site shows the old command.',
  sources: ['https://example.com'],
  next: 'Update the snippet on the home page',
  state: 'waiting',
  decidedAt: '',
  laterUntil: '',
  folder: '',
  ...overrides
});

const deck = (...proposals: Proposal[]): ProposalLedger => ({ proposals });
const notes = (...items: Note[]): NoteLedger => ({ notes: items });

describe('inboxCards', () => {
  test('lists proposals and notes newest first, each with its badge and one-line summary', () => {
    const cards = inboxCards(
      deck(proposal(), proposal({ id: 'p-2', source: 'sync', responsibility: '', createdAt: '2026-06-11T09:30:00+08:00' })),
      notes(note()),
      NOW
    );
    expect(cards).toEqual([
      { id: 'p-2', kind: 'proposal', title: 'Update the plugin', badge: 'Proposal', summary: 'A new release is out', main: 'Start', at: '2026-06-11T09:30:00+08:00', also: [] },
      { id: 'n-1', kind: 'note', title: 'The install line changed', badge: 'Note', summary: 'Update the snippet on the home page', main: 'Start', at: '2026-06-11T09:00:00+08:00', also: [] },
      { id: 'p-1', kind: 'proposal', title: 'Update the plugin', badge: 'updates', summary: 'A new release is out', main: 'Start', at: '2026-06-11T08:00:00+08:00', also: [] }
    ]);
  });

  test('hides a card put off with Later until its time, and any already decided', () => {
    const cards = inboxCards(
      deck(
        proposal({ id: 'p-later', laterUntil: '2026-06-12T08:00:00+08:00' }),
        proposal({ id: 'p-back', source: 'b', laterUntil: '2026-06-11T08:00:00+08:00' }),
        proposal({ id: 'p-started', source: 'c', state: 'started', decidedAt: '2026-06-11T09:00:00+08:00' })
      ),
      notes(note({ id: 'n-later', laterUntil: '2026-06-12T08:00:00+08:00' }), note({ id: 'n-gone', state: 'dismissed' })),
      NOW
    );
    expect(cards.map(({ id }) => id)).toEqual(['p-back']);
  });

  test('shows what is about one task as one item; a card put off, or one that closes the task, stays out of it', () => {
    const cards = inboxCards(
      deck(
        proposal({ id: 'p-old', title: 'Check the keys' }),
        proposal({ id: 'p-new', source: 'tasks:aa-001-exposed', title: 'Check what leaked', createdAt: '2026-06-11T09:30:00+08:00' }),
        proposal({ id: 'p-away', source: 'task:aa-001:send', laterUntil: '2026-06-12T08:00:00+08:00' }),
        proposal({ id: 'p-close', source: 'task:aa-001:close', closesTask: true })
      ),
      notes(note({ source: 'task:aa-001' })),
      NOW,
      subjectsIn([{ id: 'aa-001' }])
    );
    expect(cards.map(({ id, main, also }) => [id, main, also.map((other) => other.id)])).toEqual([
      ['p-new', 'Start all', ['n-1', 'p-old']],
      ['p-close', 'Close task', []]
    ]);
  });

  test('is empty when nothing waits', () => {
    expect(inboxCards(deck(), notes(), NOW)).toEqual([]);
  });
});

test("collectInbox reads the home's two ledgers and names this home's CLI", () => {
  mkdirSync(dirname(FILES.PROPOSALS), { recursive: true });
  mkdirSync(dirname(FILES.NOTES), { recursive: true });
  writeFileSync(FILES.PROPOSALS, JSON.stringify(deck(proposal({ createdAt: new Date().toISOString() }))));
  writeFileSync(FILES.NOTES, JSON.stringify(notes(note({ at: new Date().toISOString() }))));
  try {
    const inbox = collectInbox([]);
    expect(inbox.cards.map(({ id }) => id).toSorted()).toEqual(['n-1', 'p-1']);
    expect(inbox.cli).toStartWith(`AGENT_HOME='${FOLDERS.HOME}' bun "`);
    expect(inbox.cli).toEndWith('cli.ts"');
  } finally {
    rmSync(FILES.PROPOSALS, { force: true });
    rmSync(FILES.NOTES, { force: true });
  }
});
