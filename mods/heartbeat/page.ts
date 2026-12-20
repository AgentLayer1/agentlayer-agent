import { fieldsOf, textOf } from './contract';

/**
 * The web sidebar page as the runner reads it in cmux: where it is shown, and the clicks it hands over. Pure, so the
 * runner's bridge and the CLI read cmux's answers the same way.
 */

/** A click the page handed over: one of the console's lines, or a folder to show in Finder. */
export type PageClick = { n: number; line: string } | { n: number; open: string };

const listOf = (value: unknown, key: string): Record<string, unknown>[] => {
  const list = fieldsOf(value)[key];
  return Array.isArray(list) ? list.map(fieldsOf) : [];
};

/** The address a browser shows, without its query or fragment. */
export const pageAddress = (url: string): string => url.split(/[?#]/)[0] ?? url;

/** Every browser in `cmux --json tree --all`, with the ref commands take and the address it shows. */
export const browsersIn = (tree: unknown): { ref: string; url: string; docked: boolean }[] =>
  listOf(tree, 'windows')
    .flatMap((window) => listOf(window, 'workspaces'))
    .flatMap((workspace) => listOf(workspace, 'panes'))
    .flatMap((pane) => listOf(pane, 'surfaces'))
    .flatMap((surface) => {
      const [ref, url] = [textOf(surface.ref), textOf(surface.url)];
      return surface.type === 'browser' && ref && url ? [{ ref, url, docked: surface.dock_scope !== undefined }] : [];
    });

/** The ref of a browser showing `page`, the first one cmux lists; null when none does. */
export const pageSurface = (tree: unknown, page: string): string | null =>
  browsersIn(tree).find((browser) => pageAddress(browser.url) === page)?.ref ?? null;

const SIDEBAR_PAGE = '/dashboard.sidebar.html';

const inside = (home: string, path: string | undefined): boolean => path !== undefined && (path === home || path.startsWith(`${home}/`));

/**
 * Where the Dock's sidebar should go once the operator selected a workspace, read from `cmux --json tree --all` and
 * `cmux --json workspace list`: to `page` when the selected workspace's folder is in `home` and a docked browser shows
 * another agent's sidebar page, keeping the view and host from its address. Null when nothing should move.
 */
export const followMove = (tree: unknown, workspaces: unknown, home: string, page: string): { ref: string; url: string } | null => {
  const selected = listOf(workspaces, 'workspaces').find((workspace) => workspace.selected === true);
  if (!inside(home.replace(/\/$/, ''), textOf(selected?.current_directory))) {
    return null;
  }
  const other = browsersIn(tree).find(
    (browser) => browser.docked && pageAddress(browser.url).endsWith(SIDEBAR_PAGE) && pageAddress(browser.url) !== page
  );
  if (!other) {
    return null;
  }
  const kept = (other.url.split('#')[1] ?? '').split('&').filter((part) => part !== '' && !part.startsWith('agent='));
  return { ref: other.ref, url: `${page}#${kept.join('&') || 'host=cmux'}` };
};

/** The workspace the operator is in. */
export const activeWorkspace = (tree: unknown): string | null => textOf(fieldsOf(fieldsOf(tree).active).workspace_id) ?? null;

/** The clicks in what the page's outbox gave up; anything else in it is dropped. */
export const parseClicks = (text: string): PageClick[] => {
  try {
    const items: unknown = JSON.parse(text);
    return (Array.isArray(items) ? items : []).flatMap((item): PageClick[] => {
      const { n, line, open } = fieldsOf(item);
      if (typeof n !== 'number') {
        return [];
      }
      return typeof line === 'string' ? [{ n, line }] : typeof open === 'string' ? [{ n, open }] : [];
    });
  } catch {
    return [];
  }
};
