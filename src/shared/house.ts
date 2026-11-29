/**
 * The house style every generated dashboard page shares: the root dashboard (`<HOME>/dashboard.html`)
 * and each project page (`projects/<slug>/dashboard.html`). A page puts `{{HOUSE}}` first in its
 * `<style>` and adds only what is its own after it, so the palette, type and shell never fork.
 */

import { BANNER_LINES, bannerTag } from '@/hooks/banner';
import type { AgentColors } from '@/shared/persona';
import { escapeHtml } from '@/status/html-primitives';

/** Project-page templates built on the house style; a contract test holds each to it. */
export const PROJECT_PAGES = ['skills/finances/references/dashboard.html'] as const;

/**
 * The palette alone, for a page framed inside a house page that draws its own layout. Chart series
 * --c1…--c8 are the dataviz reference categorical palette, checked with its validator on both dark
 * surfaces (#0d1117, #161b22) and both light ones (#f6f8fa, #ffffff); four light slots sit under
 * 3:1, so a chart using them labels its marks or offers a table.
 */
export const HOUSE_TOKENS = `
:root {
  --bg: #0d1117;
  --side: #0a0e14;
  --panel: #161b22;
  --panel-2: #1d242e;
  --border: #2b323c;
  --hairline: rgba(48, 54, 61, 0.55);
  --text: #c9d1d9;
  --dim: #8b949e;
  --accent: #ffd866;
  --green: #3fb950;
  --amber: #d29922;
  --red: #f85149;
  --cyan: #56d4dd;
  --blue: #79c0ff;
  --magenta: #d2a8ff;
  --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, 'Cascadia Mono', monospace;
  --serif: 'Iowan Old Style', 'Charter', 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif;
  --c1: #338ced; --c2: #e76624; --c3: #00a888; --c4: #d28e05; --c5: #e24d8b; --c6: #0aac23; --c7: #9887ef; --c8: #eb6263;
  --c-other: #4a525c;
}
html[data-theme="light"] {
  --bg: #f6f8fa;
  --side: #eef1f5;
  --panel: #ffffff;
  --panel-2: #eef2f6;
  --border: #d0d7de;
  --hairline: rgba(208, 215, 222, 0.7);
  --text: #1f2328;
  --dim: #59636e;
  --accent: #9a6700;
  --green: #1a7f37;
  --amber: #bc4c00;
  --red: #cf222e;
  --cyan: #0b7285;
  --blue: #0969da;
  --magenta: #8250df;
  --c1: #257de0; --c2: #f47230; --c3: #00b894; --c4: #f2a600; --c5: #ee7fac; --c6: #008a17; --c7: #6a4ce2; --c8: #ec4647;
  --c-other: #b5bcc4;
}
`;

export const HOUSE_CSS = `${HOUSE_TOKENS}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0; display: flex; min-height: 100vh;
  background: var(--bg); color: var(--text);
  font: 14px/1.55 var(--mono);
  -webkit-font-smoothing: antialiased;
}
a { color: var(--cyan); text-decoration: none; }
a:hover { text-decoration: underline; }

/* ── sidebar ───────────────────────────────────────────────────────── */
aside {
  width: 216px; flex: none; background: var(--side);
  border-right: 1px solid var(--border);
  position: sticky; top: 0; height: 100vh;
  display: flex; flex-direction: column;
}
.side-banner { padding: 18px 18px 14px; border-bottom: 1px solid var(--border); }
.wordmark { margin: 0; color: var(--accent); font-size: 11px; line-height: 1.3; white-space: pre; }
.tagline { color: var(--cyan); font-size: 12px; margin-top: 6px; font-weight: 600; }
.tagline .ver { color: var(--dim); font-weight: normal; }
.dateline { color: var(--dim); font-size: 11px; margin-top: 4px; word-break: break-all; }
/* Location links: inherit the surrounding color, underline only on hover. */
a.plink { color: inherit; text-decoration: none; }
a.plink:hover { text-decoration: underline; text-underline-offset: 3px; }
aside nav { flex: 1; overflow-y: auto; padding: 10px; }
.nav-item {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 10px; margin: 1px 0; border-radius: 7px;
  color: var(--dim); font-size: 13px; cursor: pointer; user-select: none;
}
.nav-item:hover { color: var(--text); background: color-mix(in srgb, var(--panel-2) 60%, transparent); text-decoration: none; }
.nav-item.active { background: var(--panel-2); color: var(--accent); }
.nav-item .ico { width: 20px; text-align: center; flex: none; }
/* Surface links: data-href rows navigated via location.assign — a trailing ↗
   signals leaving the page. */
.nav-item .out { margin-left: auto; color: var(--dim); font-size: 11px; opacity: 0.7; }
.nav-item .count { margin-left: auto; font-size: 10.5px; padding: 0 7px; border-radius: 999px; background: var(--panel-2); color: var(--dim); }
.nav-item .count.warn { color: var(--amber); background: color-mix(in srgb, var(--amber) 14%, transparent); }
.nav-item .count.bad { color: var(--red); background: color-mix(in srgb, var(--red) 14%, transparent); }
.nav-group { margin: 14px 10px 4px; padding-top: 12px; border-top: 1px solid var(--border);
  color: var(--dim); font-size: 10px; font-weight: 600; letter-spacing: 0.09em; text-transform: uppercase; }
.side-foot { padding: 12px 14px 16px; border-top: 1px solid var(--border); display: grid; gap: 10px; }

/* ── main ──────────────────────────────────────────────────────────── */
main { flex: 1; min-width: 0; padding: 30px 38px 70px; }
.page { display: none; max-width: 980px; }
.page.active { display: block; }
.page > h1 { margin: 0; font-size: 24px; }
.page > h1 .accent { color: var(--accent); }
.page > .sub { color: var(--dim); margin: 4px 0 0; font-size: 13px; }

/* ── stat strip ────────────────────────────────────────────────────── */
.statstrip {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px;
  margin: 16px 0 2px;
}
.stat {
  position: relative; padding: 7px 12px 7px 14px; border-radius: 8px;
  display: flex; flex-direction: column; justify-content: center;
  background: var(--panel); border: 1px solid var(--border); overflow: hidden;
}
.stat::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 3px; background: var(--border); }
.stat.bad::before { background: var(--red); }
.stat.warn::before { background: var(--amber); }
.stat.good::before { background: var(--green); }
.stat.link { cursor: pointer; transition: border-color 0.15s, background 0.15s; }
.stat.link:hover, .stat.link:focus-visible { border-color: color-mix(in srgb, var(--border), var(--text) 15%); background: var(--panel-2); outline: none; }
.stat .top { display: flex; align-items: baseline; gap: 7px; min-width: 0; }
.stat .num { flex: none; font-size: 17px; font-weight: 600; color: var(--text); line-height: 1.2; }
.stat.bad .num { color: var(--red); }
.stat.warn .num { color: var(--amber); }
.stat.good .num { color: var(--green); }
.stat .lab { color: var(--dim); font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.05em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.stat .cap { color: var(--dim); font-size: 10.5px; margin-top: 1px; opacity: 0.75; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* ── sections ──────────────────────────────────────────────────────── */
.section { margin: 26px 0; }
/* Flush variant: when a section follows a filter input (radar tab), reuse the
 *  8px that \`h3.group:first-of-type\` gives History's first heading so the gap
 *  below the search bar is identical across both tabs. */
.section.flush { margin-top: 8px; }
.section > h2 {
  display: flex; align-items: center; gap: 12px; margin: 0 0 8px;
  color: var(--accent); font-size: 12px; font-weight: 600;
  letter-spacing: 0.07em; text-transform: uppercase;
}
.section > h2 i { flex: 1; height: 1px; background: var(--border); }
.section > h2 .right { color: var(--dim); font-weight: normal; text-transform: none; letter-spacing: 0; font-size: 12px; }
.hint { color: var(--dim); font-style: italic; padding: 4px 0; }

/* ── rows ──────────────────────────────────────────────────────────── */
.row { display: flex; align-items: baseline; gap: 12px; padding: 7px 2px; border-bottom: 1px solid var(--hairline); }
.row:last-child { border-bottom: none; }
.row .grow { flex: 1; min-width: 0; }
.row .dim, .dim { color: var(--dim); }
.good { color: var(--green); }
.warn { color: var(--amber); }
.bad { color: var(--red); }
.chip {
  background: var(--panel-2); border-radius: 4px;
  padding: 2px 8px; font-size: 11px; color: var(--dim); white-space: nowrap; flex: none;
}
a.chip:hover { color: var(--cyan); text-decoration: none; }
.chip.status { font-weight: 600; }
.chip.status.clean { color: var(--green); background: color-mix(in srgb, var(--green) 14%, transparent); }
.chip.status.findings { color: var(--amber); background: color-mix(in srgb, var(--amber) 14%, transparent); }
.chip.status.critical { color: var(--red); background: color-mix(in srgb, var(--red) 14%, transparent); }
.chip.proj i, .chip.lvl i { width: 7px; height: 7px; border-radius: 50%; display: inline-block; margin-right: 6px; }
.chip.glob { background: transparent; border: 1px solid var(--border); padding: 1px 6px; }
.chip.glob code { color: var(--green); font-size: 10.5px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
/* Category filter chips (Reports page): same pill look as the row chips,
 *  clickable, active = accent fill. */
.catchip { cursor: pointer; border: none; font: inherit; font-size: 11px; }
.catchip:hover { color: var(--text); }
/* Subtle selection: accent text + a faint bg lift, no bright fill or border. */
.catchip.active { color: var(--accent); background: var(--border); }
[data-catchips] { margin: 10px 0 18px; }
.nowrap { white-space: nowrap; }

/* ── sub-tabs ──────────────────────────────────────────────────────── */
.subtabs { display: flex; gap: 2px; border-bottom: 1px solid var(--border); margin: 18px 0 6px; overflow-x: auto; }
.subtab {
  background: none; border: none; cursor: pointer; font: 600 12px var(--mono);
  letter-spacing: 0.06em; text-transform: uppercase;
  padding: 8px 13px; color: var(--dim); border-bottom: 2px solid transparent; white-space: nowrap;
}
.subtab:hover { color: var(--text); }
.subtab.active { color: var(--accent); border-bottom-color: var(--accent); }
[data-subpanel] { display: none; }
[data-subpanel].active { display: block; }

/* ── filter input ──────────────────────────────────────────────────── */
.filter {
  width: 100%; margin: 10px 0 6px; padding: 7px 12px;
  background: var(--panel); border: 1px solid var(--border); border-radius: 7px;
  color: var(--text); font: 13px var(--mono); outline: none;
}
.filter:focus { border-color: var(--accent); }

/* ── the glance callout ────────────────────────────────────────────── */
.goaltheme {
  display: flex; flex-direction: column; gap: 3px; margin: 12px 0; padding: 14px 18px; border-radius: 12px;
  background: color-mix(in srgb, var(--magenta) 10%, transparent);
}
.goaltheme .gtheme { font-size: 18px; font-weight: 600; font-style: italic; color: var(--text); }
.glabel { font-size: 10px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--dim); }

/* ── tables ────────────────────────────────────────────────────────── */
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; color: var(--dim); font-weight: normal; font-size: 11px; text-transform: uppercase;
     letter-spacing: 0.06em; padding: 4px 10px 6px 0; border-bottom: 1px solid var(--border); }
td { padding: 6px 10px 6px 0; border-bottom: 1px solid var(--hairline); vertical-align: top; overflow-wrap: anywhere; }
tr:last-child td { border-bottom: none; }

footer { margin-top: 44px; padding: 9px 13px; color: var(--dim); font-size: 10.5px; opacity: 0.65;
  border: 1px dotted var(--border); border-radius: 6px; }
footer .sep { margin: 0 7px; opacity: 0.5; }
footer .ftage { color: var(--dim); }
footer .ftage.stale { color: var(--red); opacity: 0.9; }

/* ── corner: theme switch and page buttons ─────────────────────────── */
.corner { position: fixed; top: 18px; right: 22px; z-index: 50; display: flex; gap: 10px; align-items: center; color: var(--dim); }
.corner .theme-switch { background: var(--panel); }
.help-fab {
  width: 34px; height: 34px; border-radius: 50%;
  background: var(--panel); border: 1px solid var(--border); color: var(--dim);
  font: 600 16px var(--mono); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
  transition: color 0.15s, border-color 0.15s;
}
.help-fab:hover { color: var(--accent); border-color: var(--accent); }

/* ── info tooltip (reusable) ───────────────────────────────────────────
   \`infoTip()\` in html-render.ts emits .tip; hover or keyboard-focus reveals
   the popup. CSS-only — no JS, no external requests. */
.tip { position: relative; display: inline-flex; vertical-align: middle; margin-left: 6px; cursor: help; }
.tip-i {
  width: 14px; height: 14px; flex: none;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--border); border-radius: 50%;
  color: var(--dim); font-size: 9px; font-style: normal; font-weight: 600; line-height: 1;
}
.tip:hover .tip-i, .tip:focus-visible .tip-i, .tip:focus-within .tip-i { color: var(--accent); border-color: var(--accent); }
.tip:focus { outline: none; }
.tip-text {
  position: absolute; left: 0; top: calc(100% + 7px); z-index: 40;
  width: max-content; max-width: 320px;
  background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px;
  padding: 9px 12px; box-shadow: 0 14px 34px rgba(0, 0, 0, 0.5);
  /* Reset inherited heading styles so the text reads normally even when the
     tip sits inside an uppercase, letter-spaced section header. */
  color: var(--text); font-size: 12px; font-weight: normal; line-height: 1.5;
  text-transform: none; letter-spacing: 0; white-space: normal; text-align: left;
  opacity: 0; visibility: hidden; transform: translateY(-3px); pointer-events: none;
  transition: opacity 0.12s, transform 0.12s, visibility 0.12s;
}
.tip-text code { background: var(--side); border-radius: 4px; padding: 1px 5px; font-size: 11px; color: var(--cyan); }
.tip:hover .tip-text, .tip:focus .tip-text, .tip:focus-within .tip-text { opacity: 1; visibility: visible; transform: translateY(0); }
/* Right-edge tips: flip the popup to grow leftward so it never clips off-screen. */
.tip.tip-end .tip-text { left: auto; right: 0; }

@media (max-width: 760px) {
  body { flex-direction: column; }
  aside { width: 100%; height: auto; position: static; }
  aside nav { display: flex; overflow-x: auto; padding: 6px 10px; }
  .nav-item { flex: none; }
  .nav-group { display: none; }
  .side-foot { display: none; }
  .corner { position: static; align-self: flex-end; margin: 10px 14px 0; }
  main { padding: 20px 16px 50px; }
}
`;

export interface Banner {
  name: string;
  emoji: string;
  colors: AgentColors;
  /** The line under the tag: the root shows the home's path, a project page its own name. */
  dateline: string;
}

/** The sidebar's head: the wordmark and the agent's tag in its colours, the same on every page. */
export const sideBanner = (banner: Banner, version = ''): string =>
  [
    `<pre class="wordmark" style="color: ${escapeHtml(banner.colors.primary)}">${escapeHtml(BANNER_LINES.join('\n'))}</pre>`,
    `<div class="tagline" style="color: ${escapeHtml(banner.colors.accent)}">${escapeHtml(bannerTag(banner.name, banner.emoji))}${version ? ` <span class="ver">v${escapeHtml(version)}</span>` : ''}</div>`,
    `<div class="dateline">${banner.dateline}</div>`
  ].join('\n');

/**
 * A project page's first sidebar row, back to the root dashboard at `href` (relative to the page).
 * Arriving from the dashboard leaves it one step back in history, the only upward move Obsidian's
 * viewer allows (an up-tree assign blanks it); a page opened on its own has no history and assigns.
 * The page's own tab switches must replace history, not push it, or back lands on the last tab.
 */
export const homeRow = (name: string, href: string): string =>
  `<div class="nav-item" data-home="${escapeHtml(href)}" role="link" tabindex="0" title="Back to the dashboard"><span class="ico">↩</span>${escapeHtml(name)}</div>
<script>
(() => {
  const row = document.currentScript.previousElementSibling;
  const home = () => {
    if (history.length < 2) { location.assign(row.dataset.home); return; }
    const left = setTimeout(() => location.assign(row.dataset.home), 300);
    addEventListener("pagehide", () => clearTimeout(left), { once: true });
    history.back();
  };
  row.addEventListener("click", home);
  row.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); home(); } });
})();
</script>`;
