# Audit — the read-only SEO audit (`/seo audit`)

Read-only SEO audit for your configured site. Diagnostic — surfaces problems for you to action manually. Never publishes or edits anything live.

Run on demand whenever you want a check-in, or wire it to an arbitrary scheduler (cron, GitHub Action, launchd, CI step, etc.) at any cadence — daily, weekly, post-deploy, ad-hoc. The skill is stateless apart from the audit file it writes; prior audit files in the same directory are picked up automatically for trend comparison.

## Prerequisites

- `GSC_SITE_URL` set in `<HOME>/.claude/settings.local.json` env block (this is the site under audit)
- Google OAuth completed — run `mcp__plugin_agentlayer_agent__google_auth` once if you haven't
- Optional: `SERPAPI_KEY` configured — without it, the audit skips SERP-investigation steps for anomalies (everything else still works)

If `GSC_SITE_URL` isn't set, stop and tell the user to run `/agentlayer:configure-skills` → SEO pack to configure it.

## Step 1 — Load context

- Resolve `$SITE` = value of `GSC_SITE_URL` (e.g., `https://example.com/`); a domain property (`sc-domain:example.com`) becomes `https://example.com`
- Compute `$SITE_SLUG` = domain without protocol, lowercase, `-` for dots (e.g., `example-com`)
- Look for a matching project: scan `<HOME>/projects/*/README.md` for any that references `$SITE` or contains `$SITE_SLUG` in the directory name. If found, set `$PROJECT_DIR = <HOME>/projects/<matched-slug>/` and read its `README.md` plus any `PRIORITY-PAGES.md` / `priority-pages.md` for context (vision, focus pages).
- If `$PROJECT_DIR/audits/` exists, read the **three most recent** audit files (excluding any `TEMPLATE.md`) — used for trend comparison vs last audit.

If no matching project exists, the audit still runs — output just lands in `<HOME>/knowledge/raw/inbox/` instead.

## Step 2 — Data pulls

1. **GSC** — the last 28 days that have data. Google's data stops a few days before today, so find the end first:
   - `mcp__plugin_agentlayer_agent__gsc_query` with `dimensions: ['date']` from 60 days ago to today. The last row is `endDate`, and `startDate` is 27 days before it. Read the daily clicks too: a jump or drop inside the window is invisible in 28-day totals, so compare a full week on each side of it and lead the summary with it.
   - `mcp__plugin_agentlayer_agent__gsc_query` with `{ startDate, endDate, dimensions: ['query', 'page'], rowLimit: 25000 }`
   - `mcp__plugin_agentlayer_agent__gsc_query` with `{ startDate, endDate, dimensions: ['page'] }`
   - `mcp__plugin_agentlayer_agent__gsc_query` with `{ startDate, endDate, dimensions: [] }` for the site totals.
   - Focus on the **top 30 pages by impressions**.
   - Pull the page and total queries again for the 28 days before `startDate`, for comparison.

2. **WordPress REST** (skip cleanly if non-WP):
   ```bash
   curl -sS -f "$SITE/wp-json/wp/v2/posts?per_page=100&_fields=id,slug,link,modified,title" || echo "NOT_WORDPRESS"
   curl -sS -f "$SITE/wp-json/wp/v2/pages?per_page=100&_fields=id,slug,link,modified,title" || true
   ```
   If `NOT_WORDPRESS`, skip Rule 4 (which depends on `modified` dates) and continue.

3. **Rendered `<title>` and `<meta name="description">`** — for each top-30 URL:
   ```bash
   curl -sS -L --max-time 15 "<url>" | grep -E '<title>|<meta name="description"'
   ```
   SEO plugins (Yoast, RankMath, The SEO Framework, AIOSEO) inject meta into the rendered HTML — NOT into the REST response. Always read the rendered page. For stubborn pages (JS-rendered titles), fall back to `mcp__plugin_agentlayer_agent__browser_screenshot` to confirm what users see.

4. **PSI** — `mcp__plugin_agentlayer_agent__page_speed_audit` for the **top 5 pages by impressions**. (PSI quota is forgiving, but five is plenty for trend.)

5. **Active tasks** (only if `$PROJECT_DIR` was found) — `mcp__plugin_agentlayer_agent__task_query` with `{ project: '<slug>', status: 'active' }` and `{ project: '<slug>', status: 'open' }`. Index by page URL/slug for the threading step below.

6. **SerpAPI** (on demand, cost-aware) — when a finding calls for SERP investigation:
   - ranking slipped with no title issue
   - CTR collapsed at a strong position (top 5)
   - clicks halved on flat impressions
   - top query intent appears to have shifted

   Run: `mcp__plugin_agentlayer_agent__serpapi_search` with `{ query: '<top-query>', device: 'mobile' }` to see competitors, SERP features (AI overview, shopping carousel, PAA), and intent shifts.

   **Each call costs one SerpAPI search** — use ONLY on flagged anomalies, never on every top-30 page. If `SERPAPI_KEY` isn't configured, just note "SERP investigation skipped (no SERPAPI_KEY)" in the relevant finding's diagnosis.

   **Do NOT screenshot Google SERPs with playwright** — CAPTCHA blocks it reliably.

## Step 3 — Audit rules

Fire these rules on every top-30 page:

- **Rule 1** — `impressions > 1000` AND `ctr < 1%` AND the page's top query (most clicks) has at least 3 clicks AND `<title>` covers it neither in its words nor in a plain synonym. Google names the query for only some clicks, so below 3 clicks the "top query" is noise: skip the rule for that page, and say in the summary what share of the site's clicks had a named query and how many pages were skipped
- **Rule 2** — top-10 ranking page where `gsc_inspect`'s `indexStatusResult.verdict` ≠ `PASS` OR slug missing from sitemap (check `$SITE/sitemap_index.xml` or `$SITE/sitemap.xml`)
- **Rule 3** — meta description missing OR > 160 chars OR duplicate across pages (compare across all top-30)
- **Rule 4** — `impressions > 1000` AND `modified` date > 180 days ago (skip if `NOT_WORDPRESS`)

Then one rule on the query and page rows, for any page of the site:

- **Rule 5, within reach** — the [console](console.md) playbook's **Opportunities**. Google already finds the page relevant, so this is usually cheaper than ranking for something new. One finding per page, for its query with the most impressions, naming the query

## Step 4 — Impact ranking

For each finding:

```
impact = log10(impressions) × ctr_gap × fix_effort_weight

fix_effort_weight =
  1.0  if Rule 1 or Rule 3 (title/meta — fast wins)
  0.6  if Rule 2 or Rule 5 (content/indexability)
  0.3  if Rule 4 (structural / requires content refresh)

ctr_gap = max(0, expected_ctr_at_position − actual_ctr)
  (Rule 5: use the query's own impressions and CTR, and 6%, what position 5 would bring)
  (rough expected: pos 1 → 30%, pos 2 → 15%, pos 3 → 10%, pos 4-5 → 6%, pos 6-10 → 3%, pos 11+ → 1%)
```

Keep the **top 10** findings by impact.

## Step 5 — Thread findings into matching tasks (optional)

For each finding whose page URL or slug matches an existing active task in `$PROJECT_DIR`:

- Append an `[!info] agent · <ISO timestamp>` block to that task's `## Thread` section
- Do NOT mutate frontmatter
- Use `mcp__plugin_agentlayer_agent__task_thread` with `{ id: '<task-id>', author: 'agent', message: '<finding summary + numbers>' }`

This keeps action items in the user's existing task flow instead of duplicating them in the audit file.

## Step 6 — Write the audit file

Path:
- If `$PROJECT_DIR` exists → `$PROJECT_DIR/audits/YYYY-MM-DD.md` (create `audits/` dir if missing)
- Otherwise → `<HOME>/knowledge/raw/inbox/seo-audit-<SITE_SLUG>-YYYY-MM-DD.md`

File shape:

```markdown
---
title: SEO audit — <site domain> — <YYYY-MM-DD>
site: <$SITE>
range: <start> to <end> (28 days)
created: <today ISO>
findings: <N>
---

# SEO audit — <site domain> — <YYYY-MM-DD>

## Summary

- Top 30 pages by impressions audited
- <N> findings total (<R1 count> Rule 1 · <R2 count> Rule 2 · <R3 count> Rule 3 · <R4 count> Rule 4 · <R5 count> Rule 5)
- Top action: <one sentence — the highest-impact fix>

## Top findings (ranked by impact)

### 1. /<slug>/   `<impact score>`

| metric | 28d | Δ vs prev 28d |
|---|---|---|
| impressions | <N> | <+X% or −X%> |
| clicks | <N> | <±X%> |
| ctr | <N>% | <±X pp> |
| position | <N.N> | <±X.X> |

- **Rule:** <which rule fired>
- **Diagnosis:** <2-3 sentences. If SerpAPI was used, include competitor / SERP feature context here.>
- **Fix:** <one sentence starting with a verb — "Swap title to …", "Rewrite meta as …", "Investigate SERP intent before rewriting …">

### 2. ...

(...up to 10)

## Trends

<one short paragraph on the WoW pattern worth watching — site-wide CTR shift, position drift on a cluster, etc.>

## Next action

<one sentence — the single most impactful thing to tackle this week, and the `/seo improve <url>` that drafts it when the fix is on a page>
```

Use `−` (U+2212), not `-` (hyphen), for negative deltas. Right-align numbers in the table is fine in markdown rendering.

## Step 7 — Empty audit

If nothing substantive surfaces (all rules green, no WoW movement worth reporting), output to the user:

> All clear for `<site domain>` this week. Audit file written to `<path>` for the trail.

And still write the audit file with `findings: 0` in frontmatter and just the `## Summary` section populated. The empty trail is itself useful — confirms the run happened.

## Anti-patterns

- ❌ **Don't fix pages in this pass.** The audit surfaces problems. Once the report is written, offer [improve](improve.md) on the top finding a page change would fix.
- ❌ **Don't publish or edit pages.** Read-only.
- ❌ **Don't fan out SerpAPI calls** across every top-30 page. Each costs a query. Only on flagged anomalies.
- ❌ **Don't try to screenshot Google SERPs** with playwright — CAPTCHA blocks it. Use SerpAPI for SERP data.
- ❌ **Don't auto-update task frontmatter** when threading. Only append to `## Thread`.
- ❌ **Don't write to `<HOME>/projects/` if no matching project was found.** The fallback path is `<HOME>/knowledge/raw/inbox/` — that's where standalone audits live until promoted.
