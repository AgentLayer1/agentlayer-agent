import { fieldsOf, parseJson, textOf } from '../../../heartbeat/contract';
import { isUnder } from '../../../manuals/repo';
import { pageAddress, pageUrl, samePage, SIDEBAR_PAGE } from '../../page';

// Pure readers of what the cmux CLI prints: its tree and its workspace list.

export const DOCK_CONTROL_ID = 'agentlayer-sidebar';

const listOf = (value: unknown, key: string): Record<string, unknown>[] => {
  const list = fieldsOf(value)[key];
  return Array.isArray(list) ? list.map(fieldsOf) : [];
};

/** Every browser in the tree, with the window it is in: each window has a Dock of its own. */
export const browsersIn = (tree: unknown): { ref: string; url: string; docked: boolean; window: string | undefined }[] =>
  listOf(tree, 'windows').flatMap((window) =>
    listOf(window, 'workspaces')
      .flatMap((workspace) => listOf(workspace, 'panes'))
      .flatMap((pane) => listOf(pane, 'surfaces'))
      .flatMap((surface) => {
        const [ref, url] = [textOf(surface.ref), textOf(surface.url)];
        return surface.type === 'browser' && ref && url
          ? [{ ref, url, docked: surface.dock_scope !== undefined, window: textOf(window.ref) }]
          : [];
      })
  );

/** The ref of a browser showing `page`, the first one cmux lists; null when none does. */
export const pageSurface = (tree: unknown, page: string): string | null =>
  browsersIn(tree).find((browser) => samePage(browser.url, page))?.ref ?? null;

export const dockedSidebars = (tree: unknown): { ref: string; url: string; window: string | undefined }[] =>
  browsersIn(tree).filter((browser) => browser.docked && pageAddress(browser.url).endsWith(`/${SIDEBAR_PAGE}`));

const active = (tree: unknown): Record<string, unknown> => fieldsOf(fieldsOf(tree).active);

/** The workspace the operator is in, across every window. */
export const activeWorkspace = (tree: unknown): string | null => textOf(active(tree).workspace_id) ?? null;

/** The window the operator is in, whose workspaces `cmux workspace list --window` lists. */
export const activeWindow = (tree: unknown): string | null => textOf(active(tree).window_ref) ?? null;

/** The folder of the workspace the operator is in, from the tree's active workspace in `cmux workspace list`. */
export const activeFolder = (tree: unknown, workspaces: unknown): string | undefined => {
  const names = [activeWorkspace(tree), textOf(active(tree).workspace_ref)].flatMap((name) => (name ? [name] : []));
  const selected = listOf(workspaces, 'workspaces').find((workspace) =>
    names.some((name) => name === workspace.id || name === workspace.ref)
  );
  return textOf(selected?.current_directory);
};

/** The window that holds a workspace, by its id. */
export const windowOf = (tree: unknown, workspaceId: string): string | undefined =>
  textOf(listOf(tree, 'windows').find((window) => listOf(window, 'workspaces').some((workspace) => workspace.id === workspaceId))?.ref);

/** The workspace a `cmux events` line says was selected: its folder, and its id when the event names it. */
export const selectedWorkspace = (line: string): { folder: string; workspace: string | undefined } | undefined => {
  const event = fieldsOf(parseJson(line));
  const payload = fieldsOf(event.payload);
  const folder = event.name === 'workspace.selected' ? textOf(payload.cwd) : undefined;
  return folder === undefined ? undefined : { folder, workspace: textOf(payload.workspace_id) };
};

/**
 * The docked sidebar page to move to `home`'s, keeping its view and host, when `folder` (the selected workspace's) sits
 * in `home`; null when nothing should move. With `window`, only that window's Dock moves.
 */
export const dockMove = (
  tree: unknown,
  folder: string | undefined,
  home: string,
  window?: string | null
): { ref: string; url: string } | null => {
  if (folder === undefined || !isUnder(folder, home)) {
    return null;
  }
  const page = pageUrl(home);
  const other = dockedSidebars(tree).find((browser) => (!window || browser.window === window) && !samePage(browser.url, page));
  if (!other) {
    return null;
  }
  const kept = (other.url.split('#')[1] ?? '').split('&').filter((part) => part !== '' && !part.startsWith('agent='));
  return { ref: other.ref, url: `${page}#${kept.join('&') || 'host=cmux'}` };
};

const WORKSPACE_LINE = /^\s*\*?\s*workspace:\S+\s+(.+?)(?:\s+\[selected\])?\s*$/;
// cmux titles an unnamed workspace by its folder, which names no kind of work.
const PATH_TITLE = /^(\/|~|…\/)/;

/**
 * The workspace titles in `cmux workspace list`'s output, in its order, those that are only a folder left out.
 */
export const workspaceTitles = (stdout: string): string[] =>
  stdout
    .split('\n')
    .map((line) => WORKSPACE_LINE.exec(line)?.[1]?.trim() ?? '')
    .filter((title) => title !== '' && !PATH_TITLE.test(title));
