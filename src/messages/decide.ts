import { startPrompt, type StartContext } from '@/sessions/launch';
import type { JsonUpdate } from '@/shared/update-json';
import type { Decision, MessageChoice } from './choices';

interface Message {
  id: string;
  title: string;
  state: string;
}

/**
 * What the flow needs from a kind of message: its ledger (what's wrong with it, a change made under its lock), the
 * choice applied, how to put a started one back, and the first message of the session its Start opens.
 */
export interface MessageLedger<Ledger, Item extends Message> {
  problem: () => string;
  update: <R>(change: (ledger: Ledger) => JsonUpdate<Ledger, R>) => R;
  decide: (ledger: Ledger, id: string, choice: MessageChoice, now: Date) => Decision<Ledger, Item>;
  reopen: (ledger: Ledger, id: string) => Ledger;
  prompt: (item: Item) => string;
}

/**
 * Applies the operator's choice on a message and says what happened, or null when this kind holds no such id. Start
 * marks it started under the ledger's lock before opening anything, so a repeat, even a concurrent one, can't open a
 * second session, and puts it back if the session couldn't open.
 */
export const decideMessage = <Ledger, Item extends Message>(
  kind: MessageLedger<Ledger, Item>,
  id: string,
  choice: MessageChoice,
  context: StartContext
): string | null => {
  const problem = kind.problem();
  if (problem) {
    return problem;
  }
  const decision = kind.update((ledger) => {
    const decided = kind.decide(ledger, id, choice, context.now);
    return { next: decided.outcome === 'decided' ? decided.ledger : ledger, result: decided };
  });
  if (decision.outcome === 'unknown') {
    return null;
  }
  if (decision.outcome === 'already') {
    return `${decision.item.title}: already ${decision.item.state}.`;
  }
  const { item } = decision;
  if (choice !== 'start') {
    return choice === 'later' ? `Later: ${item.title} comes back in the morning.` : `Dismissed: ${item.title}.`;
  }
  const opened = startPrompt({ id, prompt: kind.prompt(item) }, context);
  if ('error' in opened) {
    kind.update((ledger) => ({ next: kind.reopen(ledger, id), result: undefined }));
    return `Couldn't start ${item.title}: ${opened.error}`;
  }
  return `Started: ${item.title}. ${opened.where}`;
};
