import { FOLDERS } from '@/config';
import type { MessageLedger } from '@/messages/decide';
import { resolve } from 'node:path';
import { closeFromCard } from './close-task';
import { ledgerProblem, readProposalLedger, updateProposals, type Proposal, type ProposalLedger } from './ledger';
import { decide, reopen } from './rules';

export const proposalMessages: MessageLedger<ProposalLedger, Proposal> = {
  problem: ledgerProblem,
  update: updateProposals,
  decide,
  reopen,
  waiting: () => readProposalLedger().proposals.filter(({ state }) => state === 'waiting'),
  prompt: ({ prompt, draft }) =>
    draft ? `A draft is ready at ${resolve(FOLDERS.HOME, draft)}. Read it first and work from it.\n\n${prompt}` : prompt,
  act: (proposal) => (proposal.closesTask ? () => closeFromCard(proposal) : undefined)
};
