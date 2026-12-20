import { expect, test } from 'bun:test';
import type { NoteContext } from '@/notes/adapter';
import type { Note } from '@/notes/ledger';
import { cmuxNotesAdapterWith, cmuxProposalsAnnouncerWith } from './notes';

const NOTE: Note = {
  id: 'n-1',
  at: '',
  source: 'site:snippet',
  lens: 'public-drift',
  title: 'The snippet names the old plugin',
  body: '',
  sources: [],
  next: '',
  state: 'waiting',
  decidedAt: '',
  laterUntil: '',
  folder: '',
  workspace: ''
};

const CONTEXT: NoteContext = { agentName: 'Oppi' };

const PLACE = { adapter: 'cmux', surfaceId: 's-1', workspaceId: 'w-1' } as const;

test("the notification goes to the heartbeat's tab, as a desktop notification", () => {
  const calls: string[][] = [];
  const adapter = cmuxNotesAdapterWith((args) => (calls.push(args), { ok: true, output: '' }), () => true, () => PLACE);
  adapter.deliver?.(NOTE, CONTEXT);
  expect(calls).toEqual([
    ['notify', '--title', 'Oppi · Note', '--body', 'The snippet names the old plugin', '--surface', 's-1', '--workspace', 'w-1', '--desktop', 'true']
  ]);
});

test('it is available only with cmux installed and a heartbeat in a cmux tab, and a refusal throws', () => {
  const ok = cmuxNotesAdapterWith(() => ({ ok: false, output: 'not running' }), () => true, () => PLACE);
  expect(ok.available()).toBe(true);
  expect(cmuxNotesAdapterWith(() => ({ ok: true, output: '' }), () => true, () => null).available()).toBe(false);
  expect(cmuxNotesAdapterWith(() => ({ ok: true, output: '' }), () => false, () => PLACE).available()).toBe(false);
  expect(() => ok.deliver?.(NOTE, CONTEXT)).toThrow('not running');
});

test("added proposals are announced in the heartbeat's tab, one by its title and several by their count", () => {
  const calls: string[][] = [];
  const announce = cmuxProposalsAnnouncerWith((args) => (calls.push(args), { ok: true, output: '' }), () => true, () => PLACE);
  announce(['Draft the reply'], 'Ada');
  announce(['Draft the reply', 'Run the sync'], 'Ada');
  expect(calls.map((args) => args.slice(0, 5))).toEqual([
    ['notify', '--title', 'Ada · Proposal', '--body', 'Draft the reply'],
    ['notify', '--title', 'Ada · 2 proposals', '--body', 'Draft the reply; Run the sync']
  ]);
});

test('nothing is announced without cmux, without a heartbeat tab, or with nothing added', () => {
  const calls: string[][] = [];
  const run = (args: string[]) => (calls.push(args), { ok: true, output: '' });
  cmuxProposalsAnnouncerWith(run, () => false, () => PLACE)(['Draft the reply'], 'Ada');
  cmuxProposalsAnnouncerWith(run, () => true, () => null)(['Draft the reply'], 'Ada');
  cmuxProposalsAnnouncerWith(run, () => true, () => PLACE)([], 'Ada');
  expect(calls).toEqual([]);
});
