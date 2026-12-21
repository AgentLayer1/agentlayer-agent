import { fieldsOf, textOf } from '../../../heartbeat/contract';
import { pageAddress, samePage, SIDEBAR_PAGE } from '../../page';

// Pure readers of what the cmux CLI prints (its tree and its workspace list) and of its Dock config.

/** cmux's personal Dock config, which fills the Dock of every new window; cmux 0.65 reads no per-folder one. */
export const dockConfigPath = (userHome: string): string => `${userHome}/.config/cmux/dock.json`;

const listOf = (value: unknown, key: string): Record<string, unknown>[] => {
  const list = fieldsOf(value)[key];
  return Array.isArray(list) ? list.map(fieldsOf) : [];
};

// Every surface in these windows, Dock tabs included.
const surfacesIn = (windows: Record<string, unknown>[]): Record<string, unknown>[] =>
  windows
    .flatMap((window) => listOf(window, 'workspaces'))
    .flatMap((workspace) => listOf(workspace, 'panes'))
    .flatMap((pane) => listOf(pane, 'surfaces'));

// The window the operator is in, or every window when the tree names none.
const activeWindows = (tree: unknown): Record<string, unknown>[] => {
  const active = textOf(fieldsOf(fieldsOf(tree).active).window_ref);
  return listOf(tree, 'windows').filter((window) => !active || textOf(window.ref) === active);
};

const browsers = (windows: Record<string, unknown>[]): { ref: string; url: string }[] =>
  surfacesIn(windows).flatMap((surface) => {
    const [ref, url] = [textOf(surface.ref), textOf(surface.url)];
    return surface.type === 'browser' && ref && url ? [{ ref, url }] : [];
  });

/** Every browser in the tree. */
export const browsersIn = (tree: unknown): { ref: string; url: string }[] => browsers(listOf(tree, 'windows'));

/**
 * The ref of a browser showing `page`: the one in the window the operator is in before any other, since that is the
 * page they click on; null when none does.
 */
export const pageSurface = (tree: unknown, page: string): string | null =>
  [...browsers(activeWindows(tree)), ...browsersIn(tree)].find((browser) => samePage(browser.url, page))?.ref ?? null;

/**
 * Every tab in the Dock of the window the operator is in. cmux gives every tab it makes a new ref (the tree carries no
 * id), and a tab's `url` is empty until its page has loaded.
 */
export const dockTabs = (tree: unknown): { ref: string; title: string; url: string }[] =>
  surfacesIn(activeWindows(tree)).flatMap((surface) => {
    const ref = textOf(surface.ref);
    return ref && surface.dock_scope !== undefined ? [{ ref, title: textOf(surface.title) ?? '', url: textOf(surface.url) ?? '' }] : [];
  });

/** Whether a Dock config control is a browser that opens `page`. */
export const opensPage = (control: unknown, page: string): boolean => {
  const { type, url } = fieldsOf(control);
  return type === 'browser' && typeof url === 'string' && samePage(url, page);
};

/** Whether the Dock config opens `page` in new windows. */
export const dockOpens = (config: unknown, page: string): boolean =>
  listOf(config, 'controls').some((control) => opensPage(control, page));

/** The Dock config's controls that open an agent's sidebar page, each agent's own. */
export const sidebarControls = (config: unknown): { id: string; title: string; url: string }[] =>
  listOf(config, 'controls').flatMap((control) => {
    const [id, url] = [textOf(control.id), textOf(control.url)];
    return control.type === 'browser' && id && url && pageAddress(url).endsWith(`/${SIDEBAR_PAGE}`)
      ? [{ id, title: textOf(control.title) ?? id, url }]
      : [];
  });

/** The workspace the operator is in, across every window. */
export const activeWorkspace = (tree: unknown): string | null => textOf(fieldsOf(fieldsOf(tree).active).workspace_id) ?? null;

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
