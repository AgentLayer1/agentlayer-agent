import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeEntry, readHomeState } from '@/cmux/entry';
import { FOLDERS } from '@/config';
import { buildWork } from '@/work/build';
import type { Work } from '@/work/model';
import { log } from '@/shared/log';
import { writeFileAtomic } from '@/shared/utils';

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
 * Writes this home's feed for its sidebar page: data.js, then rev.js, which the page polls and which names the data it
 * may now load. Nothing is written when the data hasn't changed.
 */
export const writeSidebarFeed = (home: string, work: Work, dir: string = FOLDERS.SIDEBAR_FEED): 'written' | 'unchanged' => {
  const json = JSON.stringify(homeEntry(home, work, readHomeState()));
  const rev = createHash('sha256').update(json).digest('hex').slice(0, 16);
  if (revisionIn(dir) === rev) {
    return 'unchanged';
  }
  writeFileAtomic(join(dir, 'data.js'), `agentPanel.apply(${json});\n`, PRIVATE);
  writeFileAtomic(join(dir, 'rev.js'), `agentPanel.rev(${JSON.stringify(rev)});\n`, PRIVATE);
  return 'written';
};

/**
 * Refreshes the feed after a proposal, a note or the heartbeat changed, from a fresh scan of the home. Never fails the
 * change that asked for it.
 */
export const redrawSidebarFeed = (home: string, work?: Work): void => {
  try {
    writeSidebarFeed(home, work ?? buildWork());
  } catch (error) {
    log.with('sidebar').warn(`sidebar feed skipped: ${error instanceof Error ? error.message : String(error)}`);
  }
};
