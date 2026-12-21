import { fieldsOf, textOf } from '../../../heartbeat/contract';
import { trimSlash } from '../../../manuals/repo';
import { pageAddress, samePage, SIDEBAR_PAGE } from '../../page';

// Pure readers of what the cmux CLI prints (its tree and workspace list) and of its Dock config.

/** Every Dock control the plugin writes has an id starting with this, which is how one is told from the operator's. */
export const CONTROL_PREFIX = 'agentlayer-';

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

export const activeWindow = (tree: unknown): string | null => textOf(fieldsOf(fieldsOf(tree).active).window_ref) ?? null;

// The window the operator is in, or every window when the tree names none.
const activeWindows = (tree: unknown): Record<string, unknown>[] => {
  const active = activeWindow(tree);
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
 * Every browser tab in the Dock of the window the operator is in. cmux gives every tab it makes a new ref (the tree
 * carries no id), and a tab's `url` is empty until its page has loaded.
 */
export const dockTabs = (tree: unknown): { ref: string; title: string; url: string }[] =>
  surfacesIn(activeWindows(tree)).flatMap((surface) => {
    const ref = textOf(surface.ref);
    return ref && surface.type === 'browser' && surface.dock_scope !== undefined
      ? [{ ref, title: textOf(surface.title) ?? '', url: textOf(surface.url) ?? '' }]
      : [];
  });

// A control the plugin wrote: the operator's own, whatever it opens, is never merged, listed or offered for removal.
const ownControl = (control: unknown): { id: string; title: string; url: string } | null => {
  const { type, id, title, url } = fieldsOf(control);
  const [ownId, address] = [textOf(id), textOf(url)];
  return type === 'browser' && ownId?.startsWith(CONTROL_PREFIX) && address && pageAddress(address).endsWith(`/${SIDEBAR_PAGE}`)
    ? { id: ownId, title: textOf(title) ?? ownId, url: address }
    : null;
};

/** Whether a Dock config control is one of the plugin's, opening `page`. */
export const opensPage = (control: unknown, page: string): boolean => {
  const own = ownControl(control);
  return own !== null && samePage(own.url, page);
};

/** Whether the Dock config opens `page` in new windows. */
export const dockOpens = (config: unknown, page: string): boolean =>
  listOf(config, 'controls').some((control) => opensPage(control, page));

/** The Dock config's controls that open an agent's sidebar page, each agent's own. */
export const sidebarControls = (config: unknown): { id: string; title: string; url: string }[] =>
  listOf(config, 'controls').flatMap((control) => {
    const own = ownControl(control);
    return own ? [own] : [];
  });

/** The workspace in `cmux workspace list` whose folder is `home` exactly, the selected one first. */
export const homeWorkspace = (listed: unknown, home: string): string | null => {
  const mine = listOf(listed, 'workspaces').filter((workspace) => {
    const folder = textOf(workspace.current_directory);
    return folder !== undefined && trimSlash(folder) === trimSlash(home);
  });
  const chosen = mine.find((workspace) => workspace.selected === true) ?? mine[0];
  return textOf(chosen?.id) ?? null;
};

/** The workspace `cmux --json workspace create` made. */
export const createdWorkspace = (answer: unknown): string | null => textOf(fieldsOf(answer).workspace_id) ?? null;
