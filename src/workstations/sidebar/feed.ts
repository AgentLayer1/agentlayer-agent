import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { FOLDERS } from '@/config';
import { log } from '@/shared/log';
import { readTextIfExists } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import type { Work } from '@/work/model';
import { readHomeState, sidebarEntry } from './entry';

const PRIVATE = 0o600;

/** Writes this home's feed when its data changed: data.json, data.js, then rev.js, which names the data the page may load. */
export const writeSidebarFeed = (
  home: string,
  work: Work,
  dir: string = FOLDERS.SIDEBAR_FEED
): 'written' | 'unchanged' => {
  const json = JSON.stringify(sidebarEntry(home, work, readHomeState()));
  const rev = createHash('sha256').update(json).digest('hex').slice(0, 16);
  const files = {
    'data.json': `${json}\n`,
    'data.js': `agentPanel.apply(${json});\n`,
    'rev.js': `agentPanel.rev(${JSON.stringify(rev)});\n`
  };
  // Skipped only when every file is this data's: two redraws in two processes can interleave and leave them mixed.
  if (Object.entries(files).every(([file, text]) => readTextIfExists(join(dir, file)) === text)) {
    return 'unchanged';
  }
  Object.entries(files).forEach(([file, text]) => writeFileAtomic(join(dir, file), text, PRIVATE));
  return 'written';
};

/** Refreshes the feed after the home changed. Never fails the change that asked for it. */
export const redrawSidebarFeed = (home: string, work: Work): 'written' | 'unchanged' | 'failed' => {
  try {
    return writeSidebarFeed(home, work);
  } catch (error) {
    log.with('sidebar').warn(`sidebar feed skipped: ${error instanceof Error ? error.message : String(error)}`);
    return 'failed';
  }
};
