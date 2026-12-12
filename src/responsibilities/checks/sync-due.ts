import { FOLDERS } from '@/config';
import { daysSince, syncLevel } from '@/notices/notices';
import { readCadence } from '@/shared/cadence';
import { todayDate } from '@/shared/date';
import { pluginName } from '@/shared/naming';
import { countOf } from '@/shared/utils';
import type { CheckResult } from './run';

/**
 * A card to run a full sync once the last one is as old as the sync notice's first level, keyed to that sync so the
 * next one retires it. A brain refresh never counts: it skips the repos, the questions and the dashboards.
 */
export const checkSyncDue = async (): Promise<CheckResult> => {
  const cadence = readCadence();
  if (cadence.welcome === 'pending') {
    return { line: 'quiet: the home is still being set up', post: [], keep: 'all' };
  }
  const age = daysSince(cadence.sync);
  if (syncLevel(age) === null) {
    return { line: `quiet: the last full sync was ${countOf(age ?? 0, 'day')} ago`, post: [], keep: [] };
  }
  const last = cadence.sync ? todayDate(new Date(cadence.sync)) : '';
  return {
    line: last
      ? `changed: the last full sync was ${countOf(age ?? 0, 'day')} ago`
      : 'changed: the home has never had a full sync',
    post: [
      {
        source: `sync-due:${last || 'never'}`,
        title: 'Run a full sync',
        trigger: last ? `The last one ran on ${last}` : 'The home has never had one',
        quote: '',
        detail:
          'A full sync fast-forwards your repos, compiles what waits into the brain, checks what needs you, and refreshes the dashboards. The heartbeat refreshes the brain on its own; the rest waits for this.',
        reach: 'Runs the sync in the session you start, asking before anything it changes outside the home.',
        estimate: '10m',
        due: '',
        folder: FOLDERS.HOME,
        prompt: `/${pluginName()}:sync`
      }
    ],
    keep: []
  };
};
