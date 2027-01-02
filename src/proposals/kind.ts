import { FOLDERS } from '@/config';
import type { MessageLedger } from '@/messages/decide';
import { resolve } from 'node:path';
import { closeFromCard } from './close-task';
import { ledgerProblem, readProposalLedger, updateProposals, type Proposal, type ProposalLedger } from './ledger';
import { decide, exchange, reopen } from './rules';

export const proposalMessages: MessageLedger<ProposalLedger, Proposal> = {
  problem: ledgerProblem,
  update: updateProposals,
  decide,
  reopen,
  items: () => readProposalLedger().proposals,
  prompt: ({ title, detail, prompt, draft, question, answer }) =>
    [
      draft && `A draft is ready at ${resolve(FOLDERS.HOME, draft)}. Read it first and work from it.`,
      // A card that asks may have no session of its own; started anyway, its question is what there is to talk through.
      question && (answer ? `The operator answered this card: ${exchange(title, answer)}.` : `This card asks ${JSON.stringify(title)}.`),
      prompt || `${detail}\n\nTalk it through with the operator, then stop.`
    ]
      .filter(Boolean)
      .join('\n\n'),
  act: (proposal) => (proposal.closesTask ? () => closeFromCard(proposal) : undefined)
};
