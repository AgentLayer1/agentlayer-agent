# The research page

There is no template. Each page is designed for its subject: a comparison of e-readers, the history of a treaty and a market scan shouldn't look alike. A few things are fixed, because the kit and the check rely on them. Everything else is yours.

## Plan the look first

Before writing any HTML, write a five-line design plan, and compare it with the generic page you'd make without thinking:

1. **Character:** what the subject feels like (clinical, warm, urgent, archival, technical) and who reads it.
2. **Shape:** the layout that fits the content best. A choice between options reads as a matrix with a verdict. A sequence reads as a timeline. Places read as cards. A process reads as numbered steps. Numbers read as a key-figures strip and a chart. A fight reads as split columns.
3. **Palette:** one accent, one supporting colour and neutrals, defined for both light and dark.
4. **Type:** system font stacks only (the page opens offline). A serif or sans for headings, a sans for the body, a mono for figures and labels.
5. **The one bold move:** spend boldness in one place, such as an oversized answer, a chart that carries the argument, or a striking header band. Keep the rest quiet.

Avoid the generic AI look: purple-to-blue gradients, everything centred, emoji headings, cards inside cards, glass blur everywhere, and sections of identical boxes. The dashboard and the explainer have a look of their own, and this page doesn't need to match it.

## What every page carries

- **One `<h1>`:** the question as a headline.
- **The answer up top:** about five lines, plain words, cited, with how sure it is (well established, mostly agreed, or contested).
- **What changed:** on a refresh only, straight after the answer: what changed, what is new, what is no longer confirmed, and a relative link to the report it refreshes, with its date.
- **What this means for you:** written from the brain in the main session, never by a reader, and never sent anywhere. Leave it out when the question is impersonal.
- **The body:** sections shaped by the subject, each with an `id` that doesn't start with `s` plus digits (those ids are reserved for sources).
- **Contested:** where good sources disagree, each side cited and the reason it's still open.
- **Unconfirmed:** what the run looked for and couldn't establish.
- **Sources:** `<ol class="sources">`, one `<li id="s1">`, `<li id="s2">`… per source, in the order first cited. Each holds an `<a href="https://…">` with the page title, plus its domain and date. Add `data-date`, `data-tier` (A primary or official, B reputable secondary, C forum, vendor or aggregator) and `data-quote` (the verbatim quote, HTML-escaped), so the kit's hover card can show them. A tier badge in the list helps a reader weigh sources at a glance.
- **Method:** a small panel or a `<details>` block with the depth, readers, queries run, sources read and kept, the claim-check counts (supported, partly supported, unsupported, dropped), the earlier work it started from, anything measured here rather than read on the web, and the date.
- **The meta block:** `<script type="application/json" id="research-meta">` holding `{"question", "depth", "date", "queries": [...], "subquestions": [...]}`. This is the one script tag you write. It never runs, and a [refresh](refresh.md) starts from it.

## Citations

A claim is cited inline as `<a class="cite" href="#s3">3</a>`. Style it as a small superscript or a pill. The kit turns every `href="#sN"` into a hover card. A claim that rests on several sources cites each of them. The check refuses a cite with no source, and a source never cited.

## Building blocks

Use whichever fit. This is a menu, not a checklist.

- **Answer box:** a large, high-contrast block at the top. Answer first, confidence after it.
- **Key figures:** three to five big numbers, each with a label and a cite.
- **Comparison table:** `<table class="sortable">`, which the kit makes sortable by clicking a header. Put `data-sort` on a cell whose text doesn't sort as itself (`data-sort="1299"` on "RM 1,299").
- **Decision matrix:** options down the side, criteria across, a verdict row, and the winner marked.
- **Timeline:** dated events on a vertical line, each cited.
- **Pros and cons:** two columns per option, kept short.
- **Callouts:** a Contested callout (both sides), a caution callout (a risk the reader must not miss), and a tip.
- **Charts:** inline `<svg>` drawn from the numbers in the findings, with labelled axes, a source line under each, and colours from the page's palette. When the dataviz skill is available, follow its palette and mark rules. No chart library and no external image. Wrap a chart worth zooming in `<figure class="diagram">` to get the expand-and-zoom button.
- **Diagrams:** `<pre class="diagram">` holding Mermaid source, with `<`, `>` and `&` escaped. The check parses every one, and the kit draws it when the machine is online and shows the source when it isn't, so anything essential goes in inline SVG.
- **Contents:** `<nav class="toc">` linking to the section ids. The kit highlights the section in view. Worth it once a page has five or more sections.
- **Expandable detail:** `<details><summary>` for depth a skimmer can skip.

## Fixed rules (the check enforces them)

- **A whole page:** `<!doctype html>`, `<html>`, `<head>` with `<meta charset="utf-8">`, a viewport meta and a `<title>`, then `<body>`.
- **Both themes:** the palette lives in CSS custom properties under `html[data-theme="light"]` and `html[data-theme="dark"]`. The shared switch sets the attribute, and floats in the top-right corner unless the header holds `<div id="theme-slot"></div>`.
- **Nothing runs but the kit:** no `<script>` besides the meta block, no `on…` attributes, no `javascript:` links, no `<iframe>`, `<form>`, `<link>`, `<object>`, `<embed>`, `<base>` or `<meta http-equiv>`.
- **Nothing loads from the web:** no remote images, fonts, stylesheets or `@import`. Links out to sources are fine.
- **The build adds a content policy** first in the head: only the plugin's own scripts run, and nothing loads but Mermaid from its pinned host. Anything the check missed is blocked at render, so a page that relies on something else simply won't show it.
- **Web text is text:** every quote, title and snippet that came from a page is HTML-escaped (`&amp;`, `&lt;`, `&gt;`, `&quot;`).

## Also

- **Narrow screens:** keep prose to a column of about 70 characters. Tables and charts may run wider, and wide tables scroll inside a wrapper on a phone.
- **Print:** `@media print` forces the light palette, hides the contents nav, and keeps cards from splitting across pages.
- **Accessibility:** aim for 4.5:1 contrast on body text in both themes. Every chart gets a `<title>` and a one-line text summary beside it.
