/**
 * What every model-written page the plugin builds holds to: markup that runs nothing the plugin didn't put there, read
 * as the browser reads it, and a content policy the browser enforces whatever a check misses.
 */
import { createHash } from 'node:crypto';

const scheme = (value: string): string => value.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();

/** Every attribute in a parsed page or fragment, with the element that carries it. */
export const attributesOf = (root: ParentNode): { element: Element; attribute: Attr }[] =>
  [...root.querySelectorAll('*')].flatMap((element) => [...element.attributes].map((attribute) => ({ element, attribute })));

/** What in these attributes would run: an `on…` handler, or a `javascript:`/`vbscript:` URL however it is spelled. */
export const runnableAttributeErrors = (attributes: readonly { attribute: Attr }[]): string[] => [
  ...(attributes.some(({ attribute }) => attribute.name.toLowerCase().startsWith('on')) ? ['an on… event attribute'] : []),
  ...(attributes.some(({ attribute }) => /^(?:javascript|vbscript):/.test(scheme(attribute.value))) ? ['a javascript: URL'] : [])
];

interface Allowances {
  scriptHosts?: readonly string[];
  styleHosts?: readonly string[];
  fontHosts?: readonly string[];
  imageSources?: readonly string[];
}

/** The SHA-256 source of each plain inline `<script>` in trusted markup, as a content policy names it. */
const scriptHashes = (trusted: string): string[] =>
  [...trusted.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (match) => `'sha256-${createHash('sha256').update(match[1] ?? '').digest('base64')}'`
  );

/**
 * A content-policy meta tag for a page: only the inline scripts in `trusted` run, and nothing loads but data URLs and
 * the sources named. It goes first in the page's `<head>`.
 */
export const policyMeta = (
  trusted: string,
  { scriptHosts = [], styleHosts = [], fontHosts = [], imageSources = [] }: Allowances = {}
): string => {
  const directive = (name: string, ...sources: readonly string[]) => [name, ...sources].join(' ');
  const policy = [
    directive('default-src', "'none'"),
    directive('script-src', ...scriptHashes(trusted), ...scriptHosts),
    directive('style-src', "'unsafe-inline'", ...styleHosts),
    directive('img-src', 'data:', ...imageSources),
    directive('font-src', 'data:', ...fontHosts),
    directive('base-uri', "'none'"),
    directive('form-action', "'none'")
  ].join('; ');
  return `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
};
