import { existsSync, readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FILES, FOLDERS } from '@/config';
import { escapeHtml } from '@/shared/html';
import { log } from '@/shared/log';
import { pluginVersion } from '@/shared/naming';
import { writeFileAtomic } from '@/shared/utils';
import type { Work } from '@/work/model';
import { buildSidebarPage } from './build';
import { joinRoster, rosterUrl } from './roster';

const fromHome = (home: string, path: string): string => relative(home, path).split(sep).join('/');


/** The built page with this home's file places filled in, relative so it works wherever the home is opened from. */
export const sidebarPageFor = (home: string, page: string = buildSidebarPage()): string => {
  const values: Record<string, string> = {
    feed: `${fromHome(home, FOLDERS.SIDEBAR_FEED)}/`,
    heartbeat: fromHome(home, FILES.HEARTBEAT_VIEW_JS),
    roster: rosterUrl(),
    version: pluginVersion()
  };
  return page.replace(/<meta name="agentlayer:(\w+)" content="[^"]*">/g, (tag, name: string) =>
    name in values ? `<meta name="agentlayer:${name}" content="${escapeHtml(values[name] ?? '')}">` : tag);
};

/** Writes this home's sidebar page when it changed, and joins the agent to the roster; never throws. */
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
