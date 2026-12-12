import { jobOf, readBook, type JobBook } from '@/responsibilities/ledger';
import { KINDS, kindOf } from '@/responsibilities/kinds';
import { loadAll, type Roots } from '@/responsibilities/load';
import type { Loaded } from '@/responsibilities/schema';
import { nextDue } from '@/responsibilities/schedule';
import { cardOf, sortCards, type ResponsibilityCard } from '@/responsibilities/view';
import { todayDate } from '@/shared/date';
import { env } from '@/shared/env';
import { GROUP } from '../../mods/shared/lanes';

/** Every responsibility's card, merged across its layers and joined with its state: the one read every surface uses. */
export const gatherCards = (roots: Roots, now: Date = new Date(), book: JobBook = readBook()): ResponsibilityCard[] =>
  cardsOf(loadAll(roots), now, book);

/** The cards of responsibilities already loaded, for a caller that read them for something else too. */
export const cardsOf = (all: readonly Loaded[], now: Date, book: JobBook): ResponsibilityCard[] => {
  const day = todayDate(now);
  return sortCards(
    all.map((loaded) => {
      const name = loaded.kind === 'valid' ? loaded.agreement.name : loaded.name;
      const state = jobOf(book, name);
      const due =
        loaded.kind === 'valid' && loaded.agreement.schedule
          ? nextDue(loaded.agreement.schedule, state, now)?.toISOString()
          : undefined;
      return scoutAsItIs(cardOf(loaded, state, day, due));
    })
  );
};

// The scout runs only while the home has notes on; with them off its card says so, not that it hasn't run yet.
const scoutAsItIs = (card: ResponsibilityCard): ResponsibilityCard =>
  kindOf(card).kind === KINDS.scout.kind && env('AGENT_NOTES_SCOUT') !== 'true' && (card.group === GROUP.active || card.group === GROUP.pilot)
    ? { ...card, line: 'waits for notes: /agentlayer:configure-skills → Notes turns them on' }
    : card;
