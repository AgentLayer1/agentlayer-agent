import { isUnder } from '../manuals/repo';
import { fieldsOf, parseJson, textOf } from './contract';

export const SIDEBAR_PAGE = 'dashboard.sidebar.html';

export const DOCK_CONTROL_ID = 'agentlayer-sidebar';

/** A home's sidebar page as a file URL, encoded as Node's `pathToFileURL` encodes it, which is how the CLI writes it. */
export const pageUrl = (home: string): string =>
  `file://${encodeURI(`${home.replace(/\/$/, '')}/${SIDEBAR_PAGE}`).replaceAll('#', '%23').replaceAll('?', '%3F')}`;

/** The page's bridge, as `cmux browser eval` reaches it (src/sidebar/page/actions.js defines it). */
export const PAGE_CALLS = {
  attach: 'agentlayerBridge.attach()',
  pending: 'agentlayerBridge.pending()',
  take: 'agentlayerBridge.take()',
  answer: (answer: { n: number; ok: boolean; line: string }): string => `agentlayerBridge.answer(${JSON.stringify(answer)})`
} as const;

/** A click the page handed over: one line of the click grammar (src/cmux/clicks.ts). */
export interface PageClick {
  n: number;
  line: string;
}

const listOf = (value: unknown, key: string): Record<string, unknown>[] => {
  const list = fieldsOf(value)[key];
  return Array.isArray(list) ? list.map(fieldsOf) : [];
};

export const pageAddress = (url: string): string => url.split(/[?#]/)[0] ?? url;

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

export const dockedSidebars = (tree: unknown): { ref: string; url: string }[] =>
  browsersIn(tree).filter((browser) => browser.docked && pageAddress(browser.url).endsWith(`/${SIDEBAR_PAGE}`));

const active = (tree: unknown): Record<string, unknown> => fieldsOf(fieldsOf(tree).active);

/** The workspace the operator is in, across every window. */
export const activeWorkspace = (tree: unknown): string | null => textOf(active(tree).workspace_id) ?? null;

/** The window the operator is in, whose workspaces `cmux workspace list --window` lists. */
export const activeWindow = (tree: unknown): string | null => textOf(active(tree).window_ref) ?? null;

/**
 * The docked sidebar page to move to `home`'s, keeping its view and host, when the workspace the operator is in sits in
 * `home`; null when nothing should move.
 */
export const followMove = (tree: unknown, workspaces: unknown, home: string): { ref: string; url: string } | null => {
  const names = [activeWorkspace(tree), textOf(active(tree).workspace_ref)].flatMap((name) => (name ? [name] : []));
  const selected = listOf(workspaces, 'workspaces').find((workspace) =>
    names.some((name) => name === workspace.id || name === workspace.ref)
  );
  const folder = textOf(selected?.current_directory);
  if (folder === undefined || !isUnder(folder, home)) {
    return null;
  }
  const page = pageUrl(home);
  const other = dockedSidebars(tree).find((browser) => pageAddress(browser.url) !== page);
  if (!other) {
    return null;
  }
  const kept = (other.url.split('#')[1] ?? '').split('&').filter((part) => part !== '' && !part.startsWith('agent='));
  return { ref: other.ref, url: `${page}#${kept.join('&') || 'host=cmux'}` };
};

/** The clicks in what the page's outbox gave up; anything else in it is dropped. */
export const parseClicks = (text: string): PageClick[] => {
  const items = parseJson(text);
  return (Array.isArray(items) ? items : []).flatMap((item): PageClick[] => {
    const { n, line } = fieldsOf(item);
    return typeof n === 'number' && typeof line === 'string' ? [{ n, line }] : [];
  });
};
