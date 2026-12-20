import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOLDERS } from '@/config';
import { log } from '@/shared/log';
import { writeFileAtomic } from '@/shared/utils';
import type { Work } from '@/work/model';
import type { Places } from '@/workstations/contract';
import { readHomeState, sidebarEntry, type HomeState } from './entry';

/** Each workstation's places for the home, by its name, so the page shown in one links to that one's. */
export type PlacesOf = (state: HomeState) => Record<string, Places>;

// The feed holds the home's proposals, notes and tasks: readable by its owner only.
const PRIVATE = 0o600;

const revisionIn = (dir: string): string => {
  try {
    return readFileSync(join(dir, 'rev.js'), 'utf8').match(/agentPanel\.rev\("([\da-f]+)"\)/)?.[1] ?? '';
  } catch {
    return '';
  }
};

/**
 * Writes this home's feed: data.json for any app that reads a file, data.js for the sidebar page (which, opened from
 * disk, can load a script but not fetch a file), then rev.js, which the page polls and which names the data it may now
 * load. Nothing is written when the data hasn't changed.
 */
export const writeSidebarFeed = (
  home: string,
  work: Work,
  placesOf: PlacesOf,
  dir: string = FOLDERS.SIDEBAR_FEED
): 'written' | 'unchanged' => {
  const state = readHomeState();
  const json = JSON.stringify({ ...sidebarEntry(home, work, state), places: placesOf(state) });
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
