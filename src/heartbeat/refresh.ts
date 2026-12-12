import { getStatus } from '@/knowledge/compile';
import { readCadence } from '@/shared/cadence';
import { lastRefreshed, refreshReason } from './rules';

/** When the brain last synced or refreshed, and why a refresh is due now ('' when it isn't). */
export interface RefreshView {
  readonly refreshedAt: string;
  readonly why: string;
}

/** When the brain last synced or refreshed, from the cadence; '' when neither ever ran. */
export const refreshedAtNow = (): string => {
  const cadence = readCadence();
  return lastRefreshed(cadence.sync, cadence['brain-refresh']);
};

/**
 * Whether the brain's backlog calls for a refresh now. A backlog that can't be read holds it, since the refresh would
 * fail at the same read; a sync running in another session is the tick's to weigh.
 */
export const refreshNow = async (now: Date): Promise<RefreshView> => {
  const refreshedAt = refreshedAtNow();
  const pending = await getStatus().then(
    (compile) => compile.pending,
    () => ({ sessions: 0, feedback: 0, inbox: 0 })
  );
  return { refreshedAt, why: refreshReason(refreshedAt, now, pending) };
};
