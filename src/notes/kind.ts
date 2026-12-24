import type { MessageLedger } from '@/messages/decide';
import { notesProblem, readNotes, updateNotes, type Note, type NoteLedger } from './ledger';
import { decideNote, notePrompt, reopenNote } from './rules';

export const noteMessages: MessageLedger<NoteLedger, Note> = {
  problem: notesProblem,
  update: updateNotes,
  decide: decideNote,
  reopen: reopenNote,
  waiting: () => readNotes().notes.filter(({ state }) => state === 'waiting'),
  prompt: notePrompt
};
