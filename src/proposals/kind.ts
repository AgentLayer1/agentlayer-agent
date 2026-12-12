import type { MessageLedger } from '@/messages/decide';
import { ledgerProblem, updateProposals, type Proposal, type ProposalLedger } from './ledger';
import { decide, reopen } from './rules';

export const proposalMessages: MessageLedger<ProposalLedger, Proposal> = {
  problem: ledgerProblem,
  update: updateProposals,
  decide,
  reopen,
  prompt: (proposal) => proposal.prompt
};
