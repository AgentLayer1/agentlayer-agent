import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FILES, FOLDERS } from '@/config';
import { ACTION_STATUS, type ActionResult } from '@/shared/activity';
import { agentDisplayName } from '@/shared/agent-name';
import { isRecord } from '@/shared/json-block';
import { callCmux } from './app';
import { actOnLine, shownLine } from './console';

/** A click the page handed over: one of the console's lines, or a folder to show in Finder. */
export type BridgeItem = { n: number; line: string } | { n: number; open: string };

// How long one wait for a click lasts; the page counts the bridge as gone after 45 seconds without one.
const WAIT_MS = 20_000;
// How long to wait before looking again for a page that isn't open.
const RETRY_MS = 5_000;

const records = (value: unknown, key: string): Record<string, unknown>[] => {
  const list = isRecord(value) ? value[key] : undefined;
  return Array.isArray(list) ? list.filter(isRecord) : [];
};

/** The ref of a browser in cmux showing `page`, read from `cmux --json tree --all`; null when none does. */
export const pageSurface = (tree: unknown, page: string): string | null => {
  const ref = records(tree, 'windows')
    .flatMap((window) => records(window, 'workspaces'))
    .flatMap((workspace) => records(workspace, 'panes'))
    .flatMap((pane) => records(pane, 'surfaces'))
    .find((surface) => surface.type === 'browser' && typeof surface.url === 'string' && surface.url.split(/[?#]/)[0] === page)?.ref;
  return typeof ref === 'string' ? ref : null;
};

/** The workspace the operator is in, where a Start opens its session. */
export const activeWorkspace = (tree: unknown): string | null => {
  const active = isRecord(tree) ? tree.active : undefined;
  return isRecord(active) && typeof active.workspace_id === 'string' ? active.workspace_id : null;
};

/** The clicks in what the page's outbox gave up; anything else in it is dropped. */
export const parseOutbox = (text: string): BridgeItem[] => {
  try {
    const items: unknown = JSON.parse(text);
    return (Array.isArray(items) ? items : []).flatMap((item): BridgeItem[] =>
      isRecord(item) && typeof item.n === 'number'
        ? typeof item.line === 'string'
          ? [{ n: item.n, line: item.line }]
          : typeof item.open === 'string'
            ? [{ n: item.n, open: item.open }]
            : []
        : []
    );
  } catch {
    return [];
  }
};

/** A Start opens its session in the workspace the operator is in, as the cmux sidebar's does. */
export const lineIn = (line: string, workspace: string | null): string =>
  workspace && /^messages decide start \S+$/.test(line.trim()) ? `${line.trim()} --workspace=${workspace}` : line;

/** The path of `href` when it is the home's folder or one of its projects' in the sidebar's data; null otherwise. */
export const folderIn = (href: string, data: unknown): string | null => {
  const folders = [isRecord(data) ? data.folder : undefined, ...records(data, 'projects').map((project) => project.folder)];
  return folders.includes(href) ? fileURLToPath(href) : null;
};

const readTree = (): unknown => {
  const listed = callCmux(['--json', 'tree', '--all']);
  try {
    return listed.ok ? JSON.parse(listed.output) : null;
  } catch {
    return null;
  }
};

const readData = (): unknown => {
  try {
    return JSON.parse(readFileSync(join(FOLDERS.SIDEBAR_FEED, 'data.json'), 'utf8'));
  } catch {
    return null;
  }
};

const openFolder = (href: string): ActionResult => {
  const path = folderIn(href, readData());
  if (!path) {
    return { status: ACTION_STATUS.failed, line: 'Refused: not one of this agent’s folders.' };
  }
  const opened = Bun.spawnSync(['/usr/bin/open', path]).exitCode === 0;
  return opened
    ? { status: ACTION_STATUS.applied, line: `Opened ${basename(path)} in Finder.` }
    : { status: ACTION_STATUS.failed, line: `Finder didn’t open ${basename(path)}.` };
};

const evalIn = (ref: string, script: string) => callCmux(['browser', '--surface', ref, 'eval', script]);

const handle = async (ref: string, item: BridgeItem): Promise<void> => {
  const result = 'line' in item ? await actOnLine(lineIn(item.line, activeWorkspace(readTree()))) : openFolder(item.open);
  console.log(shownLine(result));
  const answer = { n: item.n, ok: result.status !== ACTION_STATUS.failed, line: result.line };
  evalIn(ref, `agentlayerBridge.answer(${JSON.stringify(answer)})`);
};

// One wait for clicks on the page and what came of them; false when the page isn't open in cmux.
const pass = async (page: string): Promise<boolean> => {
  const ref = pageSurface(readTree(), page);
  if (!ref || !evalIn(ref, 'agentlayerBridge.attach()').ok) {
    return false;
  }
  const clicked = callCmux(['browser', '--surface', ref, 'wait', '--function', 'agentlayerBridge.pending()', '--timeout-ms', String(WAIT_MS)]);
  if (clicked.ok) {
    await parseOutbox(evalIn(ref, 'agentlayerBridge.take()').output).reduce(
      (done, item) => done.then(() => handle(ref, item)),
      Promise.resolve()
    );
  }
  return true;
};

/**
 * `cmux bridge`: runs the buttons of this home's sidebar page while it is open in cmux, with the console's own rules,
 * and shows a folder in Finder for its Folder buttons. Runs until stopped; returns the exit code.
 */
export const runBridge = async (): Promise<number> => {
  const page = pathToFileURL(FILES.SIDEBAR_PAGE).href;
  console.log(`${agentDisplayName()}’s sidebar bridge: its page’s buttons run here while this stays open. Ctrl+C stops it.`);
  const state = { found: true };
  while (true) {
    const found = await pass(page);
    if (!found) {
      if (state.found) {
        console.log(`Waiting for ${basename(FILES.SIDEBAR_PAGE)} to open in a cmux browser…`);
      }
      await Bun.sleep(RETRY_MS);
    }
    state.found = found;
  }
};
