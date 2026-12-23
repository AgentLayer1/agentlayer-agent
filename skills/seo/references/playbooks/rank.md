# Rank — domain authority through Open Page Rank (`/seo rank <domain>`)

A free domain-authority proxy. Requires `OPENPAGERANK_API_KEY` (free tier: 1,000 requests/day at https://www.domcop.com/openpagerank/).

## ⚠️ What this is NOT

**Open Page Rank is not Moz Domain Authority.** It uses its own algorithm and scores are not comparable to DA. Use it for:

- ✅ **Trend tracking** — "did our score move up over 6 months?"
- ✅ **Relative comparison** — "how do we compare to competitor X?"
- ❌ **Absolute benchmarking** — "is our DA 30 or 35?" (don't use this for that)

For an absolute Moz DA number, You can paste it manually from Moz's free web checker once a month.

## Tool

`open_page_rank` takes `domains`, 1 to 100 bare hostnames (no `https://`, no trailing slash): `{ domains: ["example.com", "competitor-a.com"] }`. It returns Open Page Rank's own response, with one entry per domain under `response` (each with its own `status_code` and `error`) and the data's date in `last_updated`:

- `page_rank_integer` — 0–10 scale, rounded. Quick read.
- `page_rank_decimal` — same scale with 2 decimals. Use this for trend tracking (catches small changes between months).
- `rank` — global rank among all indexed domains (lower = better).

To compare competitors, pass every domain in one call and sort by `page_rank_decimal`.

## When to use vs not

- ✅ Monthly trend snapshot for an analytics report.
- ✅ Quick sanity check of a new competitor's authority before deep analysis.
- ❌ Anything requiring Moz-comparable numbers (outreach, publisher pitches, backlink-gap analysis).
- ❌ Per-page authority (this is domain-only; OPR doesn't do page-level).
