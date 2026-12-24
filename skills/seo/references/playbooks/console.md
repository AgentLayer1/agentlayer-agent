# Console — Google Search Console data (`/seo console`)

Real search traffic data for the configured site. The `GSC_SITE_URL` env var names the Search Console property; the authenticated OAuth2 client lives under `.state/secrets/google/` and is **shared with the [speed](speed.md) playbook** — one consent flow covers both.

## Tools

| Tool | Arguments | Returns |
|---|---|---|
| `gsc_query` | `startDate`, `endDate` (YYYY-MM-DD); optional `dimensions` (any of `query`, `page`, `date`, `country`, `device`, `searchAppearance`; default `["query"]`), `page` (scopes to one URL), `rowLimit` (default 1000, up to 25000), `siteUrl` | `{ rows, rowCount }`, most clicks first (by date when grouped by `date`) |
| `gsc_inspect` | `url`; optional `siteUrl` | `inspectionResult.indexStatusResult`: `verdict` (`PASS` is indexed, `NEUTRAL` excluded, `FAIL` an error), `coverageState` (the reason in words), `lastCrawlTime`, `googleCanonical`; and `richResultsResult` |
| `gsc_sites` | none | the properties this sign-in can read |
| `google_auth` | none | runs the one-time consent flow |

A row, with `keys` in the order of `dimensions`:

```json
{ "keys": ["<query string>"], "clicks": 12, "impressions": 340, "ctr": 0.035, "position": 8.2 }
```

**Impressions before 27 April 2026 are wrong.** A [logging error](https://support.google.com/webmasters/answer/6211453) from 13 May 2025 to 27 April 2026 affected impressions, CTR and average position. Clicks were right, so a comparison that reaches back past that date compares clicks only.

When `gsc_query` fails with a permission error, compare `GSC_SITE_URL` with what `gsc_sites` lists: the string must match exactly (an `sc-domain:` prefix for a domain property, the full URL for a URL-prefix one).

## Common patterns

- **Totals and period over period:** `gsc_query` with `dimensions: []` returns one row with the site's clicks, impressions, CTR and average position for the window. Call it once per window, with windows of the same length, and compare. Add `page` for one URL's totals. Never add up rows for a total: Google returns only the top rows.
- **Underperforming pages:** `dimensions: ["page"]`, rows over 100 impressions with a CTR under 2%, most impressions first.
- **Opportunities:** `dimensions: ["query", "page"]`, rows at position 8 to 20 with at least 100 impressions, most impressions first. The whole site's rows can run to megabytes, which the host saves to a file: filter that with `jq`, never read it through.
- **One page:** `gsc_query` with `page` set for the queries that reach it, then `gsc_inspect` for indexing.

The underperforming and opportunity filters read impressions, but rows arrive by clicks: when `rowCount` equals the limit, raise `rowLimit` before calling the list complete.

## When to use vs not

- ✅ "What queries drove traffic last week?" → `gsc_query`
- ✅ "Is this URL indexed?" → `gsc_inspect`
- ✅ "Why is this page losing rank?" → `gsc_query` with `page` set and `dimensions: ["date"]` for its daily trend, then `gsc_inspect` for technical issues
- ❌ "What should I write about?" — GSC tells you what you're *already* ranking for. For a new page, use the [write](write.md) playbook.
- ❌ Real-time traffic or analytics (sessions, bounce rate) — that's GA4 territory, not Search Console.

## Setup note

If a tool fails with "Tokens not minted", the one-time OAuth dance hasn't been run yet: call `google_auth`.

This opens a browser, captures Google's consent, and persists the refresh token to `.state/secrets/google/google-tokens.json` (alongside the OAuth client JSON, in the deny-gated secrets dir) — **the same token serves Search Console and PageSpeed**, so it runs once per install.
