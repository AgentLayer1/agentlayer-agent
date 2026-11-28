/**
 * The checks every model-written HTML page shares, so nothing in it runs: event attributes and `javascript:` links.
 */

export const EVENT_ATTRIBUTE = /<[^>]*[\s/"']on[a-z]+\s*=/i;

/** Browsers read entity-encoded and whitespace-split scheme names (`&#106;avascript:`, `java\tscript:`) as the scheme. */
const schemeText = (html: string): string =>
  html
    .replace(/&#x([0-9a-f]+);?/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);?/g, (_match, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&colon;/gi, ':')
    .replace(/&(tab|newline);/gi, '')
    .replace(/[\s\u0000-\u001f]+/g, '');

/** Whether any tag in the markup carries a `javascript:` URL, however it is spelled. */
export const hasJavascriptUrl = (html: string): boolean =>
  (html.match(/<[^>]*>/g) ?? []).some((tag) => /=["']?javascript:/i.test(schemeText(tag)));
