import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { FILES } from '@/config';
import { addNotes } from '@/notes/rules';
import { EMPTY_NOTES, readNotes, updateNotes } from '@/notes/ledger';
import { EMPTY_LEDGER, readProposalLedger, updateProposals } from '@/proposals/ledger';
import { addProposals } from '@/proposals/rules';
import { decideByIds, runMessagesCommand } from './command';

const NOW = new Date('2026-11-22T10:00:00+08:00');

test('decide finds a message by its id in either ledger, and Dismiss means the same for both', () => {
  rmSync(FILES.PROPOSALS, { force: true });
  rmSync(FILES.NOTES, { force: true });
  const said = spyOn(console, 'log').mockImplementation(() => {});
  try {
    const proposal = addProposals(
      EMPTY_LEDGER,
      [
        {
          source: 'task:aa-001',
          title: 'Reply',
          trigger: 't',
          quote: '',
          detail: 'd',
          reach: 'r',
          estimate: '',
          due: '',
          prompt: 'p'
        }
      ],
      NOW
    );
    updateProposals(() => ({ next: proposal.ledger, result: undefined }));
    const note = addNotes(
      EMPTY_NOTES,
      [
        {
          source: 'site:x',
          lens: 'signals',
          title: 'Found x',
          body: 'b',
          sources: ['https://example.com/x'],
          next: 'n'
        }
      ],
      NOW
    );
    updateNotes(() => ({ next: note.ledger, result: undefined }));
    const proposalId = proposal.added[0]?.id ?? '';
    const noteId = note.added[0]?.id ?? '';
    expect(runMessagesCommand('decide', ['dismiss', proposalId])).toBe(0);
    expect(runMessagesCommand('decide', ['dismiss', noteId])).toBe(0);
    expect(readProposalLedger().proposals[0]?.state).toBe('dismissed');
    expect(readNotes().notes[0]?.state).toBe('dismissed');
    expect(runMessagesCommand('decide', ['dismiss', 'x-9'])).toBe(0);
    expect(said.mock.calls.map(([line]) => String(line))).toEqual([
      'Dismissed: Reply.',
      'Dismissed: Found x.',
      'Nothing waits with the id x-9.'
    ]);
    updateProposals(() => ({ next: proposal.ledger, result: undefined }));
    updateNotes(() => ({ next: note.ledger, result: undefined }));
    expect(runMessagesCommand('decide', ['later', proposalId, noteId]), 'both an item held, across the two ledgers').toBe(0);
    expect([readProposalLedger().proposals[0]?.laterUntil, readNotes().notes[0]?.laterUntil].every(Boolean)).toBe(true);
    expect(runMessagesCommand('decide', ['dismiss', proposalId])).toBe(0);
    expect(decideByIds('start', [proposalId, noteId], []).line, 'the first is gone, so Start is on the other').toStartWith('Found x is still waiting. Run this to start it:');
  } finally {
    said.mockRestore();
    rmSync(FILES.PROPOSALS, { force: true });
    rmSync(FILES.NOTES, { force: true });
  }
});

test("a decision on a ledger that won't parse names the file instead of saying nothing waits", () => {
  mkdirSync(dirname(FILES.PROPOSALS), { recursive: true });
  writeFileSync(FILES.PROPOSALS, '{"proposals": [{"id": "p-ab12"');
  const failed = spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(runMessagesCommand('decide', ['start', 'p-ab12'])).toBe(1);
    expect(String(failed.mock.calls[0]?.[0])).toContain('is not valid JSON');
  } finally {
    failed.mockRestore();
    rmSync(FILES.PROPOSALS, { force: true });
  }
});

test("a notes ledger that won't parse fails only a note's decision, never a proposal's", () => {
  rmSync(FILES.PROPOSALS, { force: true });
  const proposal = addProposals(
    EMPTY_LEDGER,
    [{ source: 'task:aa-001', title: 'Reply', trigger: 't', quote: '', detail: 'd', reach: 'r', estimate: '', due: '', prompt: 'p' }],
    NOW
  );
  updateProposals(() => ({ next: proposal.ledger, result: undefined }));
  mkdirSync(dirname(FILES.NOTES), { recursive: true });
  writeFileSync(FILES.NOTES, '{"notes": [');
  const said = spyOn(console, 'log').mockImplementation(() => {});
  const failed = spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(runMessagesCommand('decide', ['dismiss', proposal.added[0]?.id ?? ''])).toBe(0);
    expect(readProposalLedger().proposals[0]?.state).toBe('dismissed');
    expect(runMessagesCommand('decide', ['dismiss', 'n-ab12'])).toBe(1);
    expect(String(failed.mock.calls[0]?.[0])).toContain('is not valid JSON');
  } finally {
    said.mockRestore();
    failed.mockRestore();
    rmSync(FILES.PROPOSALS, { force: true });
    rmSync(FILES.NOTES, { force: true });
  }
});

test('cards about different things start as one queue in one session, a few at a time; cards about one thing as one piece of work', () => {
  const prompts: string[] = [];
  const launcher = { isHere: () => true, start: ({ title, prompt }: { title: string; prompt: string }) => (prompts.push(`${title}\n${prompt}`), 'Opened.') };
  const card = (source: string) => ({ source, title: `Do ${source}`, trigger: 't', quote: '', detail: 'd', reach: 'r', estimate: '', due: '', prompt: `Prompt of ${source}` });
  const start = (sources: string[]): string => {
    const { ledger, added } = addProposals(EMPTY_LEDGER, sources.map(card), NOW);
    updateProposals(() => ({ next: ledger, result: undefined }));
    decideByIds('start', added.map(({ id }) => id), [launcher]);
    return prompts.at(-1) ?? '';
  };
  try {
    const queue = start(['gh:acme/app#1', 'gh:acme/app#2', 'task:aa-001']);
    expect(queue).toStartWith('3 from the inbox\nThese 3 inbox items are a queue');
    expect(queue).toContain('at most 3 at a time');
    expect(['gh:acme/app#1', 'gh:acme/app#2', 'task:aa-001'].every((source) => queue.includes(`Prompt of ${source}`))).toBe(true);
    expect(readProposalLedger().proposals.map(({ state }) => state)).toEqual(['started', 'started', 'started']);
    expect(queue).not.toContain('about the same thing as');
    expect(start(['gh:acme/app#1', 'task:aa-001', 'task:aa-001:send']), 'two steps on one task go one after the other').toContain('## Item 3 of 3, about the same thing as item 2');
    expect(start(['task:aa-001', 'task:aa-001:send'])).toContain('are about the same thing');
  } finally {
    rmSync(FILES.PROPOSALS, { force: true });
  }
});
