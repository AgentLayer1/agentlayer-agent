import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { FOLDERS } from '@/config';
import { log } from '@/shared/log';
import { readTextIfExists } from '@/shared/text';
import { writeFileAtomic } from '@/shared/utils';
import { buildWork } from '@/work/build';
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

/**
 * Refreshes the feed after the home changed, never failing the change that asked for it: from the model a rebuild hands
 * in, else from a fresh scan, since a summary or task changed since the last rebuild would otherwise be undone.
 */
export const redrawHome = (home: string, work?: Work): 'written' | 'unchanged' | 'failed' => {
  try {
    return writeSidebarFeed(home, work ?? buildWork());
  } catch (error) {
    log.with('sidebar').warn(`sidebar feed skipped: ${error instanceof Error ? error.message : String(error)}`);
    return 'failed';
  }
};
