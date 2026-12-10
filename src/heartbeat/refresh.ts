import { getStatus } from '@/knowledge/compile';
import { readCadence } from '@/shared/cadence';
import { syncRunning } from '@/shared/sync-lock';
import { lastRefreshed, refreshReason } from './rules';

/** When the brain last synced or refreshed, and why a refresh is due now ('' when it isn't). */
export interface RefreshView {
  readonly refreshedAt: string;
  readonly why: string;
}

/**
 * Whether the brain should refresh now, as the heartbeat's status and the responsibilities' due plan both read it. A
 * sync or refresh running in another session is doing its work already, and a backlog that can't be read holds it,
 * since the refresh would fail at the same read.
 */
export const refreshNow = async (now: Date): Promise<RefreshView> => {
  const cadence = readCadence();
  const refreshedAt = lastRefreshed(cadence.sync, cadence['brain-refresh']);
  const pending = await getStatus().then(
    (compile) => compile.pending,
    () => ({ sessions: 0, feedback: 0, inbox: 0 })
  );
  return { refreshedAt, why: syncRunning(now.getTime()) ? '' : refreshReason(refreshedAt, now, pending) };
};
