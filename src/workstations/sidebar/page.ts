import { existsSync, readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { FILES, FOLDERS } from '@/config';
import { escapeHtml } from '@/shared/html';
import { log } from '@/shared/log';
import { pluginVersion } from '@/shared/naming';
import { writeFileAtomic } from '@/shared/utils';
import { buildSidebarPage } from './build';

const fromHome = (home: string, path: string): string => relative(home, path).split(sep).join('/');

/** The built page with this home's file places filled in, relative so it works wherever the home is opened from. */
export const sidebarPageFor = (home: string, page: string = buildSidebarPage()): string => {
  const values: Record<string, string> = {
    feed: `${fromHome(home, FOLDERS.SIDEBAR_FEED)}/`,
    heartbeat: fromHome(home, FILES.HEARTBEAT_VIEW_JS),
    version: pluginVersion()
  };
  return page.replace(/<meta name="agentlayer:(\w+)" content="[^"]*">/g, (tag, name: string) =>
    name in values ? `<meta name="agentlayer:${name}" content="${escapeHtml(values[name] ?? '')}">` : tag);
};

/** Writes this home's sidebar page when it changed; never throws. */
export const writeSidebarPage = (home: string): 'written' | 'unchanged' | 'failed' => {
  const path = FILES.SIDEBAR_PAGE;
  try {
    const next = sidebarPageFor(home);
    if (existsSync(path) && readFileSync(path, 'utf8') === next) {
      return 'unchanged';
    }
    writeFileAtomic(path, next);
    return 'written';
  } catch (error) {
    log.with('sidebar').warn(`sidebar page skipped: ${error instanceof Error ? error.message : String(error)}`);
    return 'failed';
  }
};
