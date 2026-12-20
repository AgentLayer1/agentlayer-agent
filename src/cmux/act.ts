import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FOLDERS } from '@/config';
import { ACTION_STATUS, type ActionResult } from '@/shared/activity';
import { isRecord } from '@/shared/json-block';
import { activeWorkspace } from '../../mods/heartbeat/page';
import { callCmux } from './app';
import { actOnLine } from './clicks';

// The lines that open a session, which open in the workspace the operator is in.
const OPENS_SESSION = /^(?:messages decide start|session (?:look|turn-on|discuss)) \S+$/;

/** A line that opens a session gets the workspace the operator is in, so it opens where the operator is. */
export const lineIn = (line: string, workspace: string | null): string =>
  workspace && OPENS_SESSION.test(line.trim()) ? `${line.trim()} --workspace=${workspace}` : line;

/** The path of `href` when it is the home's folder or one of its projects' in the sidebar's data; null otherwise. */
export const folderIn = (href: string, data: unknown): string | null => {
  const projects = isRecord(data) && Array.isArray(data.projects) ? data.projects.filter(isRecord) : [];
  const folders = [isRecord(data) ? data.folder : undefined, ...projects.map((project) => project.folder)];
  return folders.includes(href) ? fileURLToPath(href) : null;
};

const readJson = (read: () => string): unknown => {
  try {
    return JSON.parse(read());
  } catch {
    return null;
  }
};

const openFolder = (href: string): ActionResult => {
  const path = folderIn(href, readJson(() => readFileSync(join(FOLDERS.SIDEBAR_FEED, 'data.json'), 'utf8')));
  if (!path) {
    return { status: ACTION_STATUS.failed, line: 'Refused: not one of this agent’s folders.' };
  }
  return Bun.spawnSync(['/usr/bin/open', path]).exitCode === 0
    ? { status: ACTION_STATUS.applied, line: `Opened ${basename(path)} in Finder.` }
    : { status: ACTION_STATUS.failed, line: `Finder didn’t open ${basename(path)}.` };
};

const workspaceNow = (): string | null => {
  const listed = callCmux(['--json', 'tree', '--all']);
  return listed.ok ? activeWorkspace(readJson(() => listed.output)) : null;
};

/**
 * `cmux act <line>`: one click from the sidebar page, run once in this home: a click's line (a session-opening one in
 * the workspace the operator is in), or `open <file-url>` for a folder.
 */
export const act = async (line: string): Promise<ActionResult> => {
  const open = /^open (\S+)$/.exec(line.trim());
  if (open?.[1]) {
    return openFolder(open[1]);
  }
  return actOnLine(OPENS_SESSION.test(line.trim()) ? lineIn(line, workspaceNow()) : line);
};
