import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDERS } from '@/config';
import { log } from '@/shared/log';
import { writeFileAtomic } from '@/shared/utils';
import type { Work } from '@/work/model';
import type { Places } from '@/workstations/contract';
import { readHomeState, sidebarEntry, type HomeState } from './entry';
import { readRoster } from './roster';

/** Each workstation's places for the home, by its name, so the page shown in one links to that one's. */
export type PlacesOf = (state: HomeState) => Record<string, Places>;

const PRIVATE = 0o600;

const revisionIn = (dir: string): string => {
  try {
    return readFileSync(join(dir, 'rev.js'), 'utf8').match(/agentPanel\.rev\("([\da-f]+)"\)/)?.[1] ?? '';
  } catch {
    return '';
  }
};

/** Writes this home's feed when its data changed: data.json, data.js, then rev.js, which names the data the page may load. */
export const writeSidebarFeed = (
  home: string,
  work: Work,
  placesOf: PlacesOf,
  dir: string = FOLDERS.SIDEBAR_FEED
): 'written' | 'unchanged' => {
  const state = readHomeState();
  // The machine's agents travel in the home's own data: a browser may read only files under the page's folder.
  const json = JSON.stringify({ ...sidebarEntry(home, work, state), places: placesOf(state), agents: readRoster() });
  const rev = createHash('sha256').update(json).digest('hex').slice(0, 16);
  if (revisionIn(dir) === rev) {
    return 'unchanged';
  }
  writeFileAtomic(join(dir, 'data.json'), `${json}\n`, PRIVATE);
  writeFileAtomic(join(dir, 'data.js'), `agentPanel.apply(${json});\n`, PRIVATE);
  writeFileAtomic(join(dir, 'rev.js'), `agentPanel.rev(${JSON.stringify(rev)});\n`, PRIVATE);
  return 'written';
};

/** Refreshes the feed after the home changed. Never fails the change that asked for it. */
export const redrawSidebarFeed = (home: string, work: Work, placesOf: PlacesOf): 'written' | 'unchanged' | 'failed' => {
  try {
    return writeSidebarFeed(home, work, placesOf);
  } catch (error) {
    log.with('sidebar').warn(`sidebar feed skipped: ${error instanceof Error ? error.message : String(error)}`);
    return 'failed';
  }
};
