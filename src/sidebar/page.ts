import { existsSync, readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FILES, FOLDERS } from '@/config';
import { log } from '@/shared/log';
import { pluginVersion } from '@/shared/naming';
import { writeFileAtomic } from '@/shared/utils';
import type { Work } from '@/work/model';
import { buildSidebarPage } from './build';
import { joinRoster, rosterUrl } from './roster';

const fromHome = (home: string, path: string): string => relative(home, path).split(sep).join('/');

const escapeAttribute = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/**
 * The built page with this home's places filled in: where its feed and heartbeat files are (relative, so the page
 * works wherever the home is opened from), where the machine's roster is, and the plugin version that wrote it.
 */
export const sidebarPageFor = (home: string, page: string = buildSidebarPage()): string => {
  const values: Record<string, string> = {
    feed: `${fromHome(home, FOLDERS.SIDEBAR_FEED)}/`,
    heartbeat: fromHome(home, FILES.HEARTBEAT_VIEW_JS),
    roster: rosterUrl(),
    version: pluginVersion()
  };
  return page.replace(/<meta name="agentlayer:(\w+)" content="[^"]*">/g, (tag, name: string) =>
    name in values ? `<meta name="agentlayer:${name}" content="${escapeAttribute(values[name] ?? '')}">` : tag);
};

/**
 * Writes this home's sidebar page beside its dashboard when the page or its places changed, and puts the agent in the
 * machine's roster so every agent's picker can reach it. Never fails the rebuild that asked for it.
 */
export const writeSidebarPage = (home: string, work: Work): 'written' | 'unchanged' | 'failed' => {
  const path = FILES.SIDEBAR_PAGE;
  try {
    joinRoster({ name: work.agent.name, emoji: work.agent.emoji, home, page: pathToFileURL(path).href });
  } catch (error) {
    skipped('roster', error);
  }
  try {
    const next = sidebarPageFor(home);
    if (existsSync(path) && readFileSync(path, 'utf8') === next) {
      return 'unchanged';
    }
    writeFileAtomic(path, next);
    return 'written';
  } catch (error) {
    skipped('page', error);
    return 'failed';
  }
};

const skipped = (what: string, error: unknown): void =>
  log.with('sidebar').warn(`sidebar ${what} skipped: ${error instanceof Error ? error.message : String(error)}`);
