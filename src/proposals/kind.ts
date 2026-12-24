import type { MessageLedger } from '@/messages/decide';
import { closeFromCard } from './close-task';
import { CARD_ACTION, ledgerProblem, updateProposals, type Proposal, type ProposalLedger } from './ledger';
import { decide, reopen } from './rules';

export const proposalMessages: MessageLedger<ProposalLedger, Proposal> = {
  problem: ledgerProblem,
  update: updateProposals,
  decide,
  reopen,
  prompt: (proposal) => proposal.prompt,
  act: (proposal) => (proposal.action === CARD_ACTION.closeTask ? () => closeFromCard(proposal) : undefined)
};
