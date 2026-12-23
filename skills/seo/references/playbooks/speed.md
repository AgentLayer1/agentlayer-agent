# Speed — PageSpeed Insights and Core Web Vitals (`/seo speed <url>`)

Lighthouse-backed performance audit for any publicly reachable URL. Uses the free PSI v5 API (25k requests/day per OAuth project).

Authenticates via the shared Google OAuth client — the same one Search Console uses. If you've already run `mcp__plugin_agentlayer_agent__google_auth`, PageSpeed works out of the box. If not, run it once; the [console](console.md) playbook uses the same token.

Enable the "PageSpeed Insights API" in the same GCP project where the OAuth client was created. No separate API key is needed.

## Tools

- `page_speed_psi` takes `url` and an optional `strategy`: `mobile` (the default, matching Google's mobile-first ranking) or `desktop`. It returns the high-signal slice only: the performance score plus the six Core Web Vitals / performance metrics.
- `page_speed_audit` takes `url`, runs both strategies in parallel and returns `{ mobile, desktop }`, each side the same slice. Use it to compare devices.

The slice:

```json
{
  "url": "...",
  "strategy": "mobile",
  "performance_score": 78,
  "metrics": {
    "lcp_ms": 2450,
    "cls": 0.015,
    "inp_ms": 180,
    "fcp_ms": 1200,
    "tbt_ms": 340,
    "si_ms": 2800
  },
  "fetched_at": "2026-04-19T08:00:00.000Z"
}
```

## Common patterns

- **Baseline several pages:** one `page_speed_audit` call per page, in parallel.
- **Device gap:** compare `performance_score` on the two sides of one `page_speed_audit`.

## Interpreting the numbers

| Metric | Good | Needs Improvement | Poor |
|--------|------|-------------------|------|
| Performance score | ≥90 | 50–89 | <50 |
| LCP (Largest Contentful Paint) | ≤2500ms | ≤4000ms | >4000ms |
| CLS (Cumulative Layout Shift) | ≤0.1 | ≤0.25 | >0.25 |
| INP (Interaction to Next Paint) | ≤200ms | ≤500ms | >500ms |
| FCP (First Contentful Paint) | ≤1800ms | ≤3000ms | >3000ms |

Google uses Core Web Vitals (LCP, CLS, INP) as direct ranking signals. A page with Good on all three has a measurable edge over one with Needs Improvement or Poor.

## When to use vs not

- ✅ "Why is this page ranking lower on desktop than mobile?" → `page_speed_audit` to see the gap.
- ✅ "Did my perf fix land?" → rerun `page_speed_psi` after the change, compare to the pre-change baseline.
- ✅ "Baseline the top 10 pages" → `page_speed_audit` on each, saved to the audits folder.
- ❌ "Run a full Lighthouse report with screenshots" — this plugin returns only the numeric slice. For a full audit use a browser tool.
- ❌ "Monitor performance continuously" — PSI is a point-in-time sample, not a monitor. Pair with CrUX if real-field data is needed.

## Notes

- **Cold cache variance**: PSI scores vary 5–15 points run-to-run, especially on non-cached first requests. For baseline numbers, run 3× and take the median; for regression-check, same.
- **`lighthouseResult.requestedUrl` vs final URL**: if PSI follows redirects, the audit applies to the final URL. If that matters, normalize your input first.
- **Local files not supported**: PSI needs a publicly reachable URL. For local dev, use Playwright + Chrome DevTools Protocol directly.
