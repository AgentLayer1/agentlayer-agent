import { isChecksOnly, readView } from '@/heartbeat/view';
import { jobOf, readBook, type JobBook } from '@/responsibilities/ledger';
import { KINDS, kindOf } from '@/responsibilities/kinds';
import { loadAll, type Roots } from '@/responsibilities/load';
import { loadedName, type Loaded } from '@/responsibilities/schema';
import { nextDue } from '@/responsibilities/schedule';
import { cardOf, sortCards, type ResponsibilityCard } from '@/responsibilities/view';
import { todayDate } from '@/shared/date';
import { env } from '@/shared/env';
import { HEALTH, healthOf } from '../../mods/heartbeat/contract';
import { GROUP, STANDING_OF } from '../../mods/shared/lanes';

const isOnDuty = (card: ResponsibilityCard): boolean => STANDING_OF[card.group] !== 'off' && card.group !== GROUP.invalid;

/**
 * What the heartbeat has taken over from sync: each check a job on duty (or stuck on the operator) covers, itself or
 * through the shipped job it replaces. Sync leaves these to the heartbeat rather than asking a second time, but not work
 * that needs a model where only checks run, nor anything while the heartbeat is off, which nobody would do.
 */
export const coveredOnDuty = (
  cards: readonly ResponsibilityCard[],
  isOff: boolean = healthOf(readView(), new Date()) === HEALTH.off
): ReadonlySet<string> => {
  if (isOff) {
    return new Set();
  }
  const byName = new Map(cards.map((card) => [card.name, card]));
  return new Set(
    cards
      .filter((card) => isOnDuty(card) && !card.needsAi)
      .flatMap((card) => [...card.covers, ...(card.replaces ? (byName.get(card.replaces)?.covers ?? []) : [])])
  );
};

/**
 * The cards a surface lists: a shipped job left off drops out while a home copy on duty replaces it, so it's never
 * offered beside the copy that does its work. One switched on stays, so two doing the same work both show.
 */
export const withoutReplaced = (cards: readonly ResponsibilityCard[]): ResponsibilityCard[] => {
  const replaced = new Set(cards.filter(isOnDuty).flatMap((card) => (card.replaces ? [card.replaces] : [])));
  return cards.filter((card) => isOnDuty(card) || !replaced.has(card.name));
};

/** Every responsibility's card, merged across its layers and joined with its state: the one read every surface uses. */
export const gatherCards = (
  roots: Roots,
  now: Date = new Date(),
  book: JobBook = readBook(),
  checksOnly: boolean = isChecksOnly()
): ResponsibilityCard[] => cardsOf(loadAll(roots), now, book, checksOnly);

/** The cards of responsibilities already loaded, for a caller that read them for something else too. */
export const cardsOf = (all: readonly Loaded[], now: Date, book: JobBook, checksOnly: boolean): ResponsibilityCard[] => {
  const day = todayDate(now);
  return sortCards(
    all.map((loaded) => {
      const name = loadedName(loaded);
      const state = jobOf(book, name);
      const due =
        loaded.kind === 'valid' && loaded.agreement.schedule
          ? nextDue(loaded.agreement.schedule, { ...state, catchUpMinutes: loaded.agreement.catchUpMinutes }, now)?.toISOString()
          : undefined;
      const card = scoutAsItIs(cardOf(loaded, state, day, due));
      return checksOnly ? withoutModel(card) : card;
    })
  );
};

const withoutModel = (card: ResponsibilityCard): ResponsibilityCard => {
  if (kindOf(card).postsCard || !isOnDuty(card)) {
    return card;
  }
  const { nextDueAt: _nextDueAt, ...rest } = card;
  // One that failed or waits on something keeps its own words, which still say why.
  return { ...rest, needsAi: true, ...(isIdle(card) ? { line: 'needs AI' } : {}) };
};

const isIdle = (card: ResponsibilityCard): boolean => card.group === GROUP.active || card.group === GROUP.pilot;

// The scout runs only while the home has notes on; with them off its card says so, not that it hasn't run yet.
const scoutAsItIs = (card: ResponsibilityCard): ResponsibilityCard =>
  kindOf(card).kind === KINDS.scout.kind && env('AGENT_NOTES_SCOUT') !== 'true' && isIdle(card)
    ? { ...card, line: 'waits for notes: /agentlayer:configure-skills → Notes turns them on' }
    : card;
