import { expect, test } from 'bun:test';
import type { NoteContext } from '@/notes/adapter';
import type { Note } from '@/notes/ledger';
import { appleScriptString, macAlertWith, macNotesAdapterWith } from './notify';

const NOTE: Note = {
  id: 'n-1',
  at: '',
  source: 's',
  lens: 'signals',
  title: 'A "quoted" \\ title',
  body: '',
  sources: [],
  next: '',
  state: 'waiting',
  decidedAt: '',
  laterUntil: '',
  folder: '',
};

const CONTEXT: NoteContext = { agentName: 'Oppi' };

test('a title becomes an AppleScript string that quotes and backslashes cannot break out of', () => {
  expect(appleScriptString('A "quoted" \\ title')).toBe('"A \\"quoted\\" \\\\ title"');
});

test('a Mac gets a plain notification naming where the note is; another OS gets none', async () => {
  const calls: string[][] = [];
  const adapter = macNotesAdapterWith(macAlertWith(async (argv) => (calls.push(argv), true), 'darwin'));
  expect(adapter.available()).toBe(true);
  expect(macNotesAdapterWith(macAlertWith(async () => true, 'win32')).available()).toBe(false);
  await adapter.deliver?.(NOTE, CONTEXT);
  expect(calls).toEqual([
    [
      'osascript',
      '-e',
      'display notification "A \\"quoted\\" \\\\ title · in reports/notes" with title "Oppi · Note"'
    ]
  ]);
});
