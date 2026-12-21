import { fieldsOf, parseJson } from '../heartbeat/contract';

export const SIDEBAR_PAGE = 'dashboard.sidebar.html';

/** A home's sidebar page as a file URL, encoded as Node's `pathToFileURL` would, since a mod can't import it. */
export const pageUrl = (home: string): string =>
  `file://${encodeURI(`${home.replace(/\/$/, '')}/${SIDEBAR_PAGE}`).replaceAll('#', '%23').replaceAll('?', '%3F')}`;

/** The page's bridge, as a workstation's browser reaches it (src/workstations/sidebar/page/actions.js defines it). */
export const PAGE_CALLS = {
  pending: 'agentlayerBridge.pending()',
  take: (page: string): string => `agentlayerBridge.take(${JSON.stringify(page)})`,
  answer: (answer: { doc: string; n: number; ok: boolean; line: string }): string =>
    `agentlayerBridge.answer(${JSON.stringify(answer)})`
} as const;

/** A click the page handed over: one line of the click grammar (src/workstations/sidebar/clicks.ts). */
export interface PageClick {
  n: number;
  line: string;
}

export const pageAddress = (url: string): string => url.split(/[?#]/)[0] ?? url;

const decoded = (url: string): string => {
  try {
    return decodeURIComponent(pageAddress(url));
  } catch {
    return pageAddress(url);
  }
};

/**
 * Whether two file URLs name one page, whichever encoder spelled them (Node's encodes `~`, a browser may not). Every
 * escape is decoded, so `A%23` (a folder named `A#`) and `A%2523` (one named `A%23`) stay two pages.
 */
export const samePage = (url: string, page: string): boolean => decoded(url) === decoded(page);

/** What a take gave: the page load's id and its oldest fresh click; null when the page isn't the one asked for. */
export const parseTake = (text: string): { doc: string; click: PageClick | null } | null => {
  const { doc, click } = fieldsOf(parseJson(text));
  if (typeof doc !== 'string') {
    return null;
  }
  const { n, line } = fieldsOf(click);
  return { doc, click: typeof n === 'number' && typeof line === 'string' ? { n, line } : null };
};
