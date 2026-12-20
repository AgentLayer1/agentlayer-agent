import { fieldsOf, parseJson } from '../heartbeat/contract';

export const SIDEBAR_PAGE = 'dashboard.sidebar.html';

/** A home's sidebar page as a file URL, encoded as Node's `pathToFileURL` encodes it, which is how the CLI writes it. */
export const pageUrl = (home: string): string =>
  `file://${encodeURI(`${home.replace(/\/$/, '')}/${SIDEBAR_PAGE}`).replaceAll('#', '%23').replaceAll('?', '%3F')}`;

/** The page's bridge, as a workstation's browser reaches it (src/workstations/sidebar/page/actions.js defines it). */
export const PAGE_CALLS = {
  attach: 'agentlayerBridge.attach()',
  pending: 'agentlayerBridge.pending()',
  take: 'agentlayerBridge.take()',
  answer: (answer: { n: number; ok: boolean; line: string }): string => `agentlayerBridge.answer(${JSON.stringify(answer)})`
} as const;

/** A click the page handed over: one line of the click grammar (src/workstations/sidebar/clicks.ts). */
export interface PageClick {
  n: number;
  line: string;
}

export const pageAddress = (url: string): string => url.split(/[?#]/)[0] ?? url;

/** The clicks in what the page's outbox gave up; anything else in it is dropped. */
export const parseClicks = (text: string): PageClick[] => {
  const items = parseJson(text);
  return (Array.isArray(items) ? items : []).flatMap((item): PageClick[] => {
    const { n, line } = fieldsOf(item);
    return typeof n === 'number' && typeof line === 'string' ? [{ n, line }] : [];
  });
};
