import { locateLauncher, startPrompt, type StartContext } from '@/sessions/launch';
import { ACTION_STATUS, type ActionResult } from '@/shared/activity';
import { nextMorning, nowISO } from '@/shared/date';
import type { JsonUpdate } from '@/shared/update-json';
import type { Decision, MessageChoice } from './choices';

interface Message {
  id: string;
  title: string;
  state: string;
}

/**
 * What a ledger records of the operator's decision on a message.
 */
interface Decidable extends Message {
  laterUntil: string;
  decidedAt: string;
}

/**
 * The operator's choice applied to one waiting message among `items`, the same for every kind. Start and Dismiss are
 * final and record when, so a second Start changes nothing and a double click can't open two sessions; Later only puts
 * it off until the next 08:00, so it stays waiting and can be chosen again.
 */
export const decideAmong = <Item extends Decidable>(
  items: readonly Item[],
  id: string,
  choice: MessageChoice,
  now: Date
): Decision<Item[], Item> => {
  const found = items.find((item) => item.id === id);
  if (!found) {
    return { outcome: 'unknown' };
  }
  if (found.state !== 'waiting') {
    return { outcome: 'already', item: found };
  }
  const item: Item =
    choice === 'later'
      ? { ...found, laterUntil: nextMorning(now) }
      : { ...found, state: choice === 'start' ? 'started' : 'dismissed', laterUntil: '', decidedAt: nowISO(now) };
  return { outcome: 'decided', ledger: items.map((current) => (current.id === id ? item : current)), item };
};

/**
 * A started message put back to waiting and showing, for a Start whose session couldn't open.
 */
export const reopenAmong = <Item extends Decidable>(items: readonly Item[], id: string): Item[] =>
  items.map((item) => (item.id === id ? { ...item, state: 'waiting', laterUntil: '', decidedAt: '' } : item));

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
  /** What Start does itself for an item that needs no session, saying how it went; undefined for one that opens a session. */
  act?: (item: Item) => (() => string) | undefined;
}

/**
 * Applies the operator's choice on a message and says what happened, or null when this kind holds no such id. Start
 * marks it started under the ledger's lock before opening anything, so a repeat, even a concurrent one, can't open a
 * second session, and puts it back if the session couldn't open. A Start no launcher can open is handed back as the
 * command to run, the message left waiting, since nothing opened. A Start that needs no session is done here, and put
 * back the same way when it fails.
 */
export const decideMessage = <Ledger, Item extends Message>(
  kind: MessageLedger<Ledger, Item>,
  id: string,
  choice: MessageChoice,
  context: StartContext
): ActionResult | null => {
  const problem = kind.problem();
  if (problem) {
    return { status: ACTION_STATUS.failed, line: problem };
  }
  const located = choice === 'start' ? locateLauncher(context) : undefined;
  const { decision, act, byHand } = kind.update((ledger) => {
    const decided = kind.decide(ledger, id, choice, context.now);
    const ownAct = decided.outcome === 'decided' ? kind.act?.(decided.item) : undefined;
    const isLeft = choice === 'start' && !located && !ownAct;
    return {
      next: decided.outcome === 'decided' && !isLeft ? decided.ledger : ledger,
      result: { decision: decided, act: ownAct, byHand: isLeft }
    };
  });
  if (decision.outcome === 'unknown') {
    return null;
  }
  if (decision.outcome === 'already') {
    return { status: ACTION_STATUS.unchanged, line: `${decision.item.title}: already ${decision.item.state}.` };
  }
  const { item } = decision;
  if (choice !== 'start') {
    return {
      status: ACTION_STATUS.applied,
      line: choice === 'later' ? `Later: ${item.title} comes back in the morning.` : `Dismissed: ${item.title}.`
    };
  }
  const putBack = (): void => kind.update((ledger) => ({ next: kind.reopen(ledger, id), result: undefined }));
  if (act) {
    try {
      return { status: ACTION_STATUS.applied, line: act() };
    } catch (error) {
      putBack();
      return { status: ACTION_STATUS.failed, line: `${item.title}: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  const opened = startPrompt({ id, prompt: kind.prompt(item) }, context, located);
  if ('error' in opened) {
    if (!byHand) {
      putBack();
    }
    return {
      status: ACTION_STATUS.failed,
      line: `Couldn't start ${item.title}: ${opened.error} Start is available again.`
    };
  }
  if ('manual' in opened) {
    return { status: ACTION_STATUS.requested, line: `${item.title} is still waiting. Run this to start it: ${opened.manual}` };
  }
  return { status: ACTION_STATUS.applied, line: `Started: ${item.title}. ${opened.where}` };
};
