import { CLI_COMMAND } from '@/shared/naming';
import { ledgerProblem, readProposalLedger, type ProposalLedger } from './ledger';
import { roomFor, showingNow, TARGET } from './rules';

const USAGE = [
  `Usage: ${CLI_COMMAND} proposals <command>`,
  `  list [--json]   What's showing and the room for more (decide one with messages decide)`
].join('\n');

/**
 * What's showing, with ids, and the room left, as `proposals list` prints it.
 */
export const proposalsText = (ledger: ProposalLedger, now: Date): string => {
  const showing = showingNow(ledger, now);
  const lines = showing.map(({ id, title, estimate }) => `${id}  ${title}${estimate ? ` (${estimate})` : ''}`);
  return [`${showing.length} of ${TARGET} showing · room for ${roomFor(ledger, now)}`, ...lines].join('\n');
};

const list = (args: readonly string[]): number => {
  const problem = ledgerProblem();
  if (problem) {
    console.error(problem);
    return 1;
  }
  const ledger = readProposalLedger();
  const now = new Date();
  if (args.includes('--json')) {
    console.log(JSON.stringify({ target: TARGET, room: roomFor(ledger, now), showing: showingNow(ledger, now) }));
    return 0;
  }
  console.log(proposalsText(ledger, now));
  return 0;
};
/**
 * `proposals …`: the CLI over the proposals core. Returns the process exit code.
 */
export const runProposalsCommand = (command: string | undefined, args: readonly string[]): number => {
  if (command === 'list') {
    return list(args);
  }
  console.error(USAGE);
  return 1;
};
