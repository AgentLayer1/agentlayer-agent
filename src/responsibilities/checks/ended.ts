import type { EndedPr } from '@/github/ended';
import { updateNotes, type Note } from '@/notes/ledger';
import { updateProposals, type Proposal } from '@/proposals/ledger';
import { isoMs, nowISO } from '@/shared/date';

const GH_SOURCE = /^gh:([^/\s]+\/[^#\s]+#\d+)/i;

const labelOf = ({ repo, number }: EndedPr): string => `${repo}#${number}`;

/**
 * Retires the waiting cards and notes about a pull request that merged or closed since they were written, put off or
 * not: the one a card names in `pr`, else the one its source is keyed by. A card keeps which pull request did it, so
 * the tasks job can propose what's left.
 */
export const clearEnded = (ended: readonly EndedPr[], now: Date): void => {
  const decidedAt = nowISO(now);
  const byLabel = new Map(ended.map((pr) => [labelOf(pr).toLowerCase(), pr]));
  // A message written after the end already knew of it.
  const endOf = (label: string | undefined, writtenAt: string): EndedPr | undefined => {
    const end = byLabel.get(label?.toLowerCase() ?? '');
    return end && isoMs(end.at) > isoMs(writtenAt) ? end : undefined;
  };
  updateProposals((ledger) => ({
    next: {
      ...ledger,
      proposals: ledger.proposals.map((proposal): Proposal => {
        const end = endOf(proposal.pr ?? GH_SOURCE.exec(proposal.source)?.[1], proposal.createdAt);
        return end && proposal.state === 'waiting'
          ? {
              ...proposal,
              state: 'retired',
              decidedAt,
              retiredBy: `${labelOf(end)} ${end.merged ? 'merged' : 'closed'} ${nowISO(new Date(end.at)).slice(0, 16)}`
            }
          : proposal;
      })
    },
    result: undefined
  }));
  updateNotes((ledger) => ({
    next: {
      ...ledger,
      notes: ledger.notes.map(
        (note): Note =>
          note.state === 'waiting' && endOf(GH_SOURCE.exec(note.source)?.[1], note.at)
            ? { ...note, state: 'retired', decidedAt }
            : note
      )
    },
    result: undefined
  }));
};
