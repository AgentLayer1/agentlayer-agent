import { FOLDERS } from '@/config';
import { isShown } from '@/messages/choices';
import { readNotes, type NoteLedger } from '@/notes/ledger';
import { openNotes } from '@/notes/rules';
import { CARD_ACTION, readProposalLedger, type ProposalLedger } from '@/proposals/ledger';
import { showingNow } from '@/proposals/rules';
import { cliFor } from '@/shared/naming';

/**
 * One message the agent surfaced on its own, as the dashboard's Inbox lists it.
 */
export interface InboxCard {
  id: string;
  kind: 'proposal' | 'note';
  title: string;
  /**
   * The responsibility that made it, else what it is: `Proposal` or `Note`.
   */
  badge: string;
  /**
   * A proposal's trigger, a note's next step.
   */
  summary: string;
  /**
   * What its first button does: open a session, or close the task.
   */
  main: 'Start' | 'Close task';
  at: string;
}

export interface Inbox {
  /**
   * The CLI's command for this home, which the card's decide lines start with.
   */
  cli: string;
  cards: InboxCard[];
}

const newestFirst = (a: InboxCard, b: InboxCard): number => Date.parse(b.at) - Date.parse(a.at);

/**
 * What the sidebar's inbox shows for one home: proposals and notes, newest first, those put off with Later hidden
 * until their time.
 */
export const inboxCards = (proposals: ProposalLedger, notes: NoteLedger, now: Date): InboxCard[] =>
  [
    ...showingNow(proposals, now).map(
      (card): InboxCard => ({
        id: card.id,
        kind: 'proposal',
        title: card.title,
        badge: card.responsibility || 'Proposal',
        summary: card.trigger,
        main: card.action === CARD_ACTION.closeTask ? 'Close task' : 'Start',
        at: card.at
      })
    ),
    ...openNotes(notes, now)
      .filter((note) => isShown(note.laterUntil, now.getTime()))
      .map((note): InboxCard => ({ id: note.id, kind: 'note', title: note.title, badge: 'Note', summary: note.next, main: 'Start', at: note.at }))
  ].toSorted(newestFirst);

export const collectInbox = (now: Date = new Date()): Inbox => ({
  cli: cliFor(FOLDERS.HOME),
  cards: inboxCards(readProposalLedger(), readNotes(), now)
});
