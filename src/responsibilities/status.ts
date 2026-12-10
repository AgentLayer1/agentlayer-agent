import { FOLDERS } from '@/config';
import { readState } from '@/responsibilities/ledger';
import { loadAll, type Roots } from '@/responsibilities/load';
import { nextDue } from '@/responsibilities/schedule';
import { cardOf, sortCards, type ResponsibilityCard } from '@/responsibilities/view';
import { todayDate } from '@/shared/date';

/** Every responsibility's card, merged across its layers and joined with its state: the one read every surface uses. */
export const gatherCards = (roots: Roots, now: Date = new Date(), stateDir: string = FOLDERS.RESPONSIBILITY_STATE): ResponsibilityCard[] => {
  const day = todayDate(now);
  return sortCards(
    loadAll(roots).map((loaded) => {
      const name = loaded.kind === 'valid' ? loaded.agreement.name : loaded.name;
      const state = readState(name, stateDir);
      const due =
        loaded.kind === 'valid' && loaded.agreement.schedule
          ? nextDue(loaded.agreement.schedule, state.lastRunAt, now)?.toISOString()
          : undefined;
      return cardOf(loaded, state, day, due);
    })
  );
};
