import { FOLDERS, PLUGIN_VERSION, isInitialized } from '@/config';
import { codexPluginCache } from '@/hosts/plugin-roots';
import { readTextIfExists } from '@/shared/text';
import { join } from 'node:path';
import { fetchedSince } from './plugin-copy';
import { compareSemver, parseChangelog, parseChangelogText, readHomeBaseline, releasesBetween } from './version';

export type UpgradeState = 'current' | 'pending' | 'onboard';

export interface UpgradeStatus {
  state: UpgradeState;
  /** HOME template baseline, or null when no version.json exists. */
  baseline: string | null;
  /** The version an upgrade brings this home to: the running plugin's, or a newer one Codex has fetched. */
  target: string;
  /** Released versions in `(baseline, target]` per the CHANGELOG. */
  releasesBehind: number;
}

/**
 * Local, zero-network upgrade signal.
 * - `current`  — the home is on the newest version here (or a fresh home not yet `/init`-ed).
 * - `pending`  — an upgrade awaits: HOME migrations, and the plugin copy itself where Codex has fetched a newer one.
 * - `onboard`  — an established home (this agent's data dir present) with no version.json yet;
 *                run `/agentlayer:upgrade` once to start tracking.
 */
export const getUpgradeStatus = (): UpgradeStatus => {
  const fetched = fetchedSince(FOLDERS.ROOT, codexPluginCache());
  const target = fetched?.version ?? PLUGIN_VERSION;
  const baseline = readHomeBaseline();

  if (baseline === null) {
    return { state: isInitialized() ? 'onboard' : 'current', baseline: null, target, releasesBehind: 0 };
  }
  if (!fetched && compareSemver(baseline, target) >= 0) {
    return { state: 'current', baseline, target, releasesBehind: 0 };
  }
  const releases = fetched ? parseChangelogText(readTextIfExists(join(fetched.dir, 'CHANGELOG.md'))) : parseChangelog();
  // Where the home moved on without this computer's copy, what waits is counted from the copy.
  const from = compareSemver(baseline, PLUGIN_VERSION) > 0 && fetched ? PLUGIN_VERSION : baseline;
  return { state: 'pending', baseline, target, releasesBehind: releasesBetween(releases, from, target) };
};
