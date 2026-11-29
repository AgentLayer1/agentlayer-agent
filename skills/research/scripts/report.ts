/**
 * Checks a research page the model wrote whole, then writes it beside its card with the shared chrome added.
 *
 *   bun report.ts check <page.html>              validate a draft
 *   bun report.ts write <page.html> <card.md>    write <card>.html beside the saved card
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';
import { DIAGRAM_VIEWER_BLOCK, MERMAID_MODULE, diagramViewerBlockOf } from '../../../src/shared/diagram-viewer';
import { THEME_BLOCK, themeBlockOf } from '../../../src/shared/theme';
import { DIAGRAM_SELECTOR, diagramErrors, pageDiagrams } from '../../engineer/scripts/diagrams';

/** A link to a source (`#s3`), as opposed to one to a section. */
const CITE_HREF = /^#s\d+$/;

const KIT_START = '<!-- research-kit:start -->';
const KIT_END = '<!-- research-kit:end -->';
const KIT_BLOCK = new RegExp(`${KIT_START}[\\s\\S]*?${KIT_END}\\n?`);
const CSP_START = '<!-- research-csp:start -->';
const CSP_END = '<!-- research-csp:end -->';
const CSP_BLOCK = new RegExp(`${CSP_START}[\\s\\S]*?${CSP_END}\\n?`);

/** A page without the blocks the build adds, so a built page checks and rebuilds like its draft. */
const withoutChrome = (html: string): string =>
  html
    .replace(CSP_BLOCK, '')
    .replace(KIT_BLOCK, '')
    .replace(themeBlockOf(html) ?? '', '')
    .replace(diagramViewerBlockOf(html) ?? '', '');

// The page owns its look; the plugin owns every line that runs. The checks read the page as the browser will, so a
// spelling the browser accepts can't slip past them; the build's content policy stops at render whatever they miss.
const FORBIDDEN = ['link', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'base', 'portal'];
const ANCHORS = new Set(['a', 'area']);
const URL_ATTRIBUTES = ['src', 'href', 'xlink:href', 'srcset', 'imagesrcset', 'poster', 'data', 'action', 'formaction', 'background', 'ping', 'manifest'];
const LOCAL_SCHEMES = new Set(['data:', 'about:', 'blob:']);
const REMOTE_CSS = /@import|url\(\s*["']?\s*(?!data:)(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

const scheme = (value: string): string => value.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();

/** Every URL an attribute's value names: one for most, each candidate for a `srcset`. */
const urlsOf = (name: string, value: string): string[] =>
  name.endsWith('srcset') ? value.split(',').map((candidate) => candidate.trim().split(/\s+/)[0] ?? '') : [value];

/**
 * Whether loading the URL would leave the machine: anything but a fragment, a data URL or a local path. A
 * protocol-relative `//host/…` on a page opened from disk resolves to a file URL with a host, a network share.
 */
const loadsFromWeb = (url: string): boolean => {
  const trimmed = url.trim();
  if (trimmed === '' || trimmed.startsWith('#')) {
    return false;
  }
  const resolved = URL.parse(trimmed, 'file:///page.html');
  if (resolved === null) {
    return true;
  }
  return resolved.protocol === 'file:' ? resolved.hostname !== '' : !LOCAL_SCHEMES.has(resolved.protocol);
};

/** All the CSS a page holds: its style elements and its style attributes. */
const cssOf = (document: Document): string[] => [
  ...[...document.querySelectorAll('style')].map((style) => style.textContent ?? ''),
  ...[...document.querySelectorAll('[style]')].map((element) => element.getAttribute('style') ?? '')
];

const runErrors = (document: Document): string[] => {
  const attributes = [...document.querySelectorAll('*')].flatMap((element) => [...element.attributes].map((attribute) => ({ element, attribute })));
  const scripts = [...document.querySelectorAll('script')].filter(
    (script) => (script.getAttribute('type') ?? '').trim().toLowerCase() !== 'application/json'
  );
  const forbidden = FORBIDDEN.filter((selector) => document.querySelector(selector));
  const remote = attributes.filter(
    ({ element, attribute }) =>
      URL_ATTRIBUTES.includes(attribute.name.toLowerCase()) &&
      !ANCHORS.has(element.localName) &&
      urlsOf(attribute.name.toLowerCase(), attribute.value).some(loadsFromWeb)
  );
  return [
    ...(scripts.length ? ['a <script> that runs; the kit owns every script (only the JSON research-meta block is yours)'] : []),
    ...forbidden.map((tag) => `a <${tag}> element`),
    ...(document.querySelector('meta[http-equiv]') ? ['a <meta http-equiv> element'] : []),
    ...(attributes.some(({ attribute }) => attribute.name.toLowerCase().startsWith('on')) ? ['an on… event attribute'] : []),
    ...(attributes.some(({ attribute }) => /^(?:javascript|vbscript):/.test(scheme(attribute.value))) ? ['a javascript: URL'] : []),
    ...(remote.length || cssOf(document).some((text) => REMOTE_CSS.test(text))
      ? ['something loaded from the web (an image, font, stylesheet or import); the page opens offline, so draw it inline']
      : [])
  ];
};

const sourceErrors = (document: Document): string[] => {
  const sources = [...document.querySelectorAll('li[id]')].filter((item) => /^s\d+$/.test(item.id));
  const listed = new Set(sources.map((item) => item.id));
  const cited = new Set(
    [...document.querySelectorAll('a[href]')]
      .map((anchor) => anchor.getAttribute('href') ?? '')
      .filter((href) => CITE_HREF.test(href))
      .map((href) => href.slice(1))
  );
  return [
    ...(listed.size ? [] : ['no sources: each source is an <li id="sN"> holding a link to it']),
    ...[...cited].filter((id) => !listed.has(id)).map((id) => `a cite points at #${id}, which no source has`),
    ...[...listed].filter((id) => !cited.has(id)).map((id) => `source #${id} is never cited; cite it or drop it`),
    ...sources
      .filter((item) => ![...item.querySelectorAll('a[href]')].some((link) => /^https:\/\//i.test(link.getAttribute('href') ?? '')))
      .map((item) => `source #${item.id} has no https link`)
  ];
};

const paletteErrors = (document: Document): string[] => {
  const css = [...document.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n');
  return ['light', 'dark']
    .filter((theme) => !new RegExp(`\\[data-theme=["']?${theme}["']?\\]`).test(css))
    .map((theme) => `no palette keyed on html[data-theme="${theme}"]`);
};

const metaErrors = (document: Document): string[] => {
  const source = document.querySelector('script#research-meta')?.textContent;
  if (source === undefined || source === null) {
    return ['no research-meta block: <script type="application/json" id="research-meta"> with the question, depth, date and queries'];
  }
  try {
    const meta: unknown = JSON.parse(source);
    const fields = typeof meta === 'object' && meta !== null ? meta : {};
    const missing = ['question', 'depth', 'date', 'queries'].filter((key) => !(key in fields));
    return missing.length ? [`research-meta lacks ${missing.join(', ')}`] : [];
  } catch {
    return ['research-meta is not valid JSON'];
  }
};

interface TagSpans {
  startTag?: { endOffset: number };
  endTag?: { startOffset: number };
}

// jsdom types an element's location as a plain one; an element's carries its start tag, and its end tag when it has one.
const isTagSpans = (location: unknown): location is TagSpans =>
  typeof location === 'object' && location !== null && 'startTag' in location;

/** The draft as the browser parses it, with where its head and body open and close in the source. */
const parsed = (html: string) => {
  const dom = new JSDOM(html, { includeNodeLocations: true });
  const { document } = dom.window;
  const tags = (node: Node): TagSpans => {
    const location: unknown = dom.nodeLocation(node);
    return isTagSpans(location) ? location : {};
  };
  return { document, head: tags(document.head), body: tags(document.body) };
};

/**
 * What stops a draft from being written: anything that would run or load from the web, a cite that leads nowhere, a
 * diagram that won't draw, a page with no dark and light palette, or no record of how it was researched.
 */
export const checkPage = async (html: string): Promise<string[]> => {
  const page = withoutChrome(html);
  const { document, head, body } = parsed(page);
  const h1s = document.querySelectorAll('h1').length;
  const diagrams = pageDiagrams(document);
  return [
    ...(head.endTag && body.endTag ? [] : ['a whole page: <html>, <head> and <body>, each closed']),
    ...(h1s === 1 ? [] : [`exactly one <h1>, found ${h1s}`]),
    ...runErrors(document),
    ...paletteErrors(document),
    ...sourceErrors(document),
    ...metaErrors(document),
    ...diagrams.errors,
    ...(await diagramErrors(diagrams.diagrams))
  ];
};

const KIT = `${KIT_START}
<style>
  .rk-card { position: absolute; z-index: 60; max-width: min(380px, 90vw); padding: 12px 14px; border-radius: 12px; font: 13px/1.45 system-ui, sans-serif;
    color: CanvasText; background: Canvas; border: 1px solid color-mix(in srgb, CanvasText 18%, transparent);
    box-shadow: 0 12px 32px rgba(0, 0, 0, .22); pointer-events: none; opacity: 0; transform: translateY(4px); transition: opacity .12s, transform .12s; }
  .rk-card.shown { opacity: 1; transform: none; }
  .rk-card b { display: block; margin-bottom: 2px; }
  .rk-card small { display: block; opacity: .65; margin-bottom: 6px; }
  .rk-card q { display: block; font-style: italic; opacity: .9; }
  table.sortable th { cursor: pointer; user-select: none; }
  table.sortable th[aria-sort="ascending"]::after { content: " ▲"; font-size: .7em; }
  table.sortable th[aria-sort="descending"]::after { content: " ▼"; font-size: .7em; }
  @media print { .rk-card { display: none !important; } }
</style>
<script>
(() => {
  const card = document.createElement("div");
  card.className = "rk-card";
  card.setAttribute("role", "tooltip");
  document.body.append(card);
  const fill = (source) => {
    const link = source.querySelector("a[href^='http']");
    const host = link ? new URL(link.href).hostname.replace(/^www\\./, "") : "";
    const parts = [["b", link ? link.textContent : source.textContent], ["small", [host, source.dataset.date].filter(Boolean).join(" · ")]];
    if (source.dataset.quote) { parts.push(["q", source.dataset.quote]); }
    card.replaceChildren(...parts.map(([tag, text]) => Object.assign(document.createElement(tag), { textContent: text })));
  };
  const show = (anchor) => {
    const source = document.getElementById(anchor.getAttribute("href").slice(1));
    if (!source) { return; }
    fill(source);
    const box = anchor.getBoundingClientRect();
    card.style.left = Math.max(8, Math.min(window.scrollX + box.left, window.scrollX + innerWidth - card.offsetWidth - 8)) + "px";
    card.style.top = window.scrollY + box.bottom + 8 + "px";
    card.classList.add("shown");
  };
  const hide = () => card.classList.remove("shown");
  [...document.querySelectorAll("a[href^='#s']")].filter((anchor) => ${CITE_HREF}.test(anchor.getAttribute("href"))).forEach((anchor) => {
    anchor.addEventListener("mouseenter", () => show(anchor));
    anchor.addEventListener("focus", () => show(anchor));
    anchor.addEventListener("mouseleave", hide);
    anchor.addEventListener("blur", hide);
  });

  const cellValue = (row, index) => {
    const text = (row.cells[index]?.dataset.sort ?? row.cells[index]?.textContent ?? "").trim();
    const number = Number(text.replace(/[^0-9.\\-]/g, ""));
    return text !== "" && /\\d/.test(text) && !Number.isNaN(number) ? number : text.toLowerCase();
  };
  document.querySelectorAll("table.sortable").forEach((table) => {
    const body = table.tBodies[0];
    table.querySelectorAll("thead th").forEach((head, index) => {
      head.tabIndex = 0;
      const sort = () => {
        const ascending = head.getAttribute("aria-sort") !== "ascending";
        table.querySelectorAll("thead th").forEach((other) => other.removeAttribute("aria-sort"));
        head.setAttribute("aria-sort", ascending ? "ascending" : "descending");
        const rows = [...body.rows].sort((a, b) => {
          const left = cellValue(a, index);
          const right = cellValue(b, index);
          return (left > right ? 1 : left < right ? -1 : 0) * (ascending ? 1 : -1);
        });
        body.append(...rows);
      };
      head.addEventListener("click", sort);
      head.addEventListener("keydown", (event) => { if (event.key === "Enter") { sort(); } });
    });
  });

  const links = [...document.querySelectorAll("nav.toc a[href^='#']")];
  const sections = links.map((link) => document.getElementById(link.getAttribute("href").slice(1))).filter(Boolean);
  if (sections.length) {
    const seen = new IntersectionObserver((entries) => {
      entries.filter((entry) => entry.isIntersecting).forEach((entry) => {
        links.forEach((link) => link.classList.toggle("active", link.getAttribute("href") === "#" + entry.target.id));
      });
    }, { rootMargin: "-20% 0px -70% 0px" });
    sections.forEach((section) => seen.observe(section));
  }

  const boxes = [...document.querySelectorAll("${DIAGRAM_SELECTOR}")];
  if (boxes.length) {
    // Screenshots wait for this, as they do on the explainer pages.
    window.__renderDone = false;
    boxes.forEach((box) => { box.dataset.source = box.textContent; });
    import("${MERMAID_MODULE}").then(({ default: mermaid }) => {
      const draw = async () => {
        const dark = document.documentElement.getAttribute("data-theme") === "dark";
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme: dark ? "dark" : "default" });
        await Promise.all(boxes.map(async (box, index) => {
          try {
            const { svg } = await mermaid.render("rk-diagram-" + index + "-" + Date.now(), box.dataset.source);
            box.innerHTML = svg;
          } catch (error) {
            box.textContent = box.dataset.source;
          }
        }));
      };
      document.addEventListener("themechange", draw);
      return draw();
    }).catch(() => {}).finally(() => { window.__renderDone = true; });
  }
})();
</script>
${KIT_END}
`;

const scriptHashes = (...blocks: string[]): string[] =>
  blocks.flatMap((block) =>
    [...block.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
      (match) => `'sha256-${createHash('sha256').update(match[1] ?? '').digest('base64')}'`
    )
  );

/**
 * The page's content policy: only the plugin's own scripts run, Mermaid loads from its pinned host, and nothing else
 * reaches the network. It holds whatever the checks miss, since the browser enforces it as it renders.
 */
const POLICY = [
  'default-src \'none\'',
  `script-src ${[...scriptHashes(THEME_BLOCK, DIAGRAM_VIEWER_BLOCK, KIT), new URL(MERMAID_MODULE).origin].join(' ')}`,
  'style-src \'unsafe-inline\'',
  'img-src data:',
  'font-src data:',
  'base-uri \'none\'',
  'form-action \'none\''
].join('; ');

const CSP = `${CSP_START}\n<meta http-equiv="Content-Security-Policy" content="${POLICY}">\n${CSP_END}\n`;

/**
 * The page with its content policy first in the head, the shared theme switch last in it, and the kit (plus the
 * diagram viewer when it draws any) before the body closes, each placed where the parser found the tags.
 */
export const buildPage = (html: string): string => {
  const bare = withoutChrome(html);
  const { document, head, body } = parsed(bare);
  if (!head.startTag || !head.endTag || !body.endTag) {
    throw new Error('a whole page needs <head> and <body>, each closed; run check first');
  }
  const diagrams = document.querySelector('.diagram') ? `${DIAGRAM_VIEWER_BLOCK}\n` : '';
  return [
    { at: body.endTag.startOffset, text: `${diagrams}${KIT}` },
    { at: head.endTag.startOffset, text: `${THEME_BLOCK}\n` },
    { at: head.startTag.endOffset, text: `\n${CSP}` }
  ].reduce((page, { at, text }) => page.slice(0, at) + text + page.slice(at), bare);
};

const fail = (message: string): never => {
  console.error(`error: ${message}`);
  process.exit(1);
};

const checked = async (path: string): Promise<string> => {
  const html = existsSync(path) ? readFileSync(path, 'utf-8') : fail(`no page at ${path}`);
  const errors = await checkPage(html);
  errors.forEach((error) => console.error(`error: ${error}`));
  if (errors.length) {
    process.exit(1);
  }
  return html;
};

if (import.meta.main) {
  const [command, first, second] = process.argv.slice(2);
  if (command === 'check' && first) {
    await checked(first);
    console.log('ok');
  } else if (command === 'write' && first && second) {
    const html = await checked(first);
    if (!existsSync(second)) {
      fail(`no card at ${second}; pass the absolute path report_write returned`);
    }
    const page = join(dirname(second), `${basename(second, '.md')}.html`);
    writeFileSync(page, buildPage(html));
    console.log(page);
  } else {
    console.error('usage: bun report.ts check <page.html> | write <page.html> <card.md>');
    process.exit(1);
  }
}
