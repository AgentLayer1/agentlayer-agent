/**
 * Checks a research page the model wrote whole, then writes it beside its card with the shared chrome added.
 *
 *   bun report.ts check <page.html>              validate a draft
 *   bun report.ts write <page.html> <card.md>    write <card>.html beside the saved card
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DIAGRAM_VIEWER_BLOCK, MERMAID_MODULE, diagramViewerBlockOf } from '../../../src/shared/diagram-viewer';
import { EVENT_ATTRIBUTE, hasJavascriptUrl } from '../../../src/shared/html-guard';
import { THEME_BLOCK, themeBlockOf } from '../../../src/shared/theme';
import { diagramErrors, pageDiagrams } from '../../engineer/scripts/diagrams';

/** A link to a source (`#s3`), as opposed to one to a section. */
const CITE_HREF = /^#s\d+$/;

const KIT_START = '<!-- research-kit:start -->';
const KIT_END = '<!-- research-kit:end -->';
const KIT_BLOCK = new RegExp(`${KIT_START}[\\s\\S]*?${KIT_END}\\n?`);
const META = /<script\b[^>]*\sid=(["'])research-meta\1[^>]*>([\s\S]*?)<\/script>/i;

/** A page without the blocks the build adds, so a built page checks and rebuilds like its draft. */
const withoutChrome = (html: string): string =>
  html.replace(KIT_BLOCK, '').replace(themeBlockOf(html) ?? '', '').replace(diagramViewerBlockOf(html) ?? '', '');

// The page owns its look; the plugin owns every line that runs. Web text quoted into a page is never markup that runs.
const FORBIDDEN_TAG = /<(link|iframe|frame|object|embed|form|base)\b/i;
const SCRIPT_TAG = /<script\b([^>]*)>/gi;
const REFRESH_META = /<meta\b[^>]*http-equiv/i;
const REMOTE_LOAD = /<(?!a\b)[a-z][^>]*\s(?:src|href|srcset|poster|data|xlink:href)\s*=\s*["']?\s*(?:https?:)?\/\//i;
const REMOTE_CSS = /@import|url\(\s*["']?\s*(?:https?:)?\/\//i;

const sourceErrors = (html: string): string[] => {
  const entries = [...html.matchAll(/<li\b[^>]*\sid=(["'])(s\d+)\1[^>]*>([\s\S]*?)<\/li>/gi)];
  const listed = new Set(entries.map((match) => match[2] ?? ''));
  const cited = new Set([...html.matchAll(/\shref=(["'])#(s\d+)\1/g)].map((match) => match[2] ?? ''));
  return [
    ...(listed.size ? [] : ['no sources: each source is an <li id="sN"> holding a link to it']),
    ...[...cited].filter((id) => !listed.has(id)).map((id) => `a cite points at #${id}, which no source has`),
    ...[...listed].filter((id) => !cited.has(id)).map((id) => `source #${id} is never cited; cite it or drop it`),
    ...entries
      .filter((match) => !/\bhref=(["'])https?:\/\//.test(match[3] ?? ''))
      .map((match) => `source #${match[2]} has no https link`)
  ];
};

const metaErrors = (html: string): string[] => {
  const source = META.exec(html)?.[2];
  if (source === undefined) {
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

/**
 * What stops a draft from being written: anything that would run or load from the web, a cite that leads nowhere, a
 * diagram that won't draw, a page with no dark and light palette, or no record of how it was researched.
 */
export const checkPage = async (html: string): Promise<string[]> => {
  const page = withoutChrome(html);
  const scripts = [...page.matchAll(SCRIPT_TAG)].filter((match) => !/\btype=(["'])application\/json\1/i.test(match[1] ?? ''));
  const forbidden = FORBIDDEN_TAG.exec(page)?.[1];
  const h1s = (page.match(/<h1\b/gi) ?? []).length;
  const diagrams = pageDiagrams(page);
  return [
    ...diagrams.errors,
    ...(await diagramErrors(diagrams.diagrams)),
    ...(/<html\b/i.test(page) && /<\/head>/i.test(page) && /<\/body>/i.test(page) ? [] : ['a whole page: <html>, <head> and <body>']),
    ...(h1s === 1 ? [] : [`exactly one <h1>, found ${h1s}`]),
    ...(scripts.length ? ['a <script> that runs; the kit owns every script (only the JSON research-meta block is yours)'] : []),
    ...(forbidden ? [`a <${forbidden.toLowerCase()}> tag`] : []),
    ...(EVENT_ATTRIBUTE.test(page) ? ['an on… event attribute'] : []),
    ...(REFRESH_META.test(page) ? ['a <meta http-equiv>'] : []),
    ...(hasJavascriptUrl(page) ? ['a javascript: URL'] : []),
    ...(REMOTE_LOAD.test(page) || REMOTE_CSS.test(page)
      ? ['something loaded from the web (an image, font, stylesheet or import); the page opens offline, so draw it inline']
      : []),
    ...(/\[data-theme=["']?(light|dark)/.test(page) ? [] : ['no palette keyed on html[data-theme="light"] / [data-theme="dark"]']),
    ...sourceErrors(page),
    ...metaErrors(page)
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

  const boxes = [...document.querySelectorAll("pre.diagram")];
  if (boxes.length) {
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
    }).catch(() => {});
  }
})();
</script>
${KIT_END}
`;

/** The page with the shared theme switch in its head, and the kit (plus the diagram viewer when it draws any) before `</body>`. */
export const buildPage = (html: string): string => {
  const bare = withoutChrome(html);
  const diagrams = /class=(["'])[^"']*\bdiagram\b/.test(bare) ? `${DIAGRAM_VIEWER_BLOCK}\n` : '';
  return bare
    .replace(/<\/head>/i, () => `${THEME_BLOCK}\n</head>`)
    .replace(/<\/body>(?![\s\S]*<\/body>)/i, () => `${diagrams}${KIT}</body>`);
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
