import { FOLDERS } from '@/config';
import { isShown } from '@/messages/choices';
import { bySubject, subjectsIn, type SubjectOf } from '@/messages/subject';
import { readNotes, type NoteLedger } from '@/notes/ledger';
import { openNotes } from '@/notes/rules';
import { readProposalLedger, type ProposalLedger } from '@/proposals/ledger';
import { showingNow, type ShownOption } from '@/proposals/rules';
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
   * What its first button does: open a session, on all it holds when there are others, or close the task.
   */
  main: 'Start' | 'Start all' | 'Close task';
  /**
   * The answers it offers when its title is a question, each with what it does.
   */
  options?: readonly ShownOption[];
  at: string;
  /**
   * The others about the same task or pull request, which its choices fall on too.
   */
  also: { id: string; title: string }[];
}

type Single = Omit<InboxCard, 'also'> & { about: string };

export interface Inbox {
  /**
   * The CLI's command for this home, which the card's decide lines start with.
   */
  cli: string;
  cards: InboxCard[];
}

const newestFirst = (a: Single, b: Single): number => Date.parse(b.at) - Date.parse(a.at);

/**
 * What the sidebar's inbox shows for one home: proposals and notes, newest first, those put off with Later hidden
 * until their time, and those about the same thing as one.
 */
export const inboxCards = (
  proposals: ProposalLedger,
  notes: NoteLedger,
  now: Date,
  aboutOf: SubjectOf = subjectsIn([])
): InboxCard[] => {
  const singles = [
    ...showingNow(proposals, now, aboutOf).map(
      (card): Single => ({
        id: card.id,
        kind: 'proposal',
        title: card.title,
        badge: card.responsibility || 'Proposal',
        summary: card.trigger,
        main: card.closesTask ? 'Close task' : 'Start',
        ...(card.options ? { options: card.options } : {}),
        at: card.at,
        about: card.about ?? ''
      })
    ),
    ...openNotes(notes, now)
      .filter((note) => isShown(note.laterUntil, now.getTime()))
      .map((note): Single => ({ id: note.id, kind: 'note', title: note.title, badge: 'Note', summary: note.next, main: 'Start', at: note.at, about: aboutOf(note) }))
  ].toSorted(newestFirst);
  return bySubject(singles).map(({ about: _about, also, ...card }) => ({
    ...card,
    main: also.length ? 'Start all' : card.main,
    also: also.map(({ id, title }) => ({ id, title }))
  }));
};

export const collectInbox = (tasks: readonly { readonly id: string }[], now: Date = new Date()): Inbox => ({
  cli: cliFor(FOLDERS.HOME),
  cards: inboxCards(readProposalLedger(), readNotes(), now, subjectsIn(tasks))
});
