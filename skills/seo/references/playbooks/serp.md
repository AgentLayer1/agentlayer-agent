# SERP — live Google results through SerpAPI (`/seo serp <query>`)

Live SERP ground-truth for SEO diagnosis. Requires `SERPAPI_KEY` (paid plan at https://serpapi.com).

## ⚠️ Cost awareness

Each call consumes one search from the SerpAPI plan. Use it when the question genuinely needs live Google SERP data — ranking diagnosis, SERP-feature detection, intent analysis, competitor ranking snapshot. Don't use it to answer questions that GSC already answers (what *we* rank for, our own CTR, impressions) or that web search can answer (topic research, summarised web knowledge).

## ⚠️ Don't use playwright for SERPs

Google CAPTCHAs headless browsers on `google.com/search?q=...`. Playwright will reliably fail there. SerpAPI is the correct tool for SERP capture.

## Tool

`serpapi_search` runs one SERP query, for example `{ query: "reed diffuser", num: 20, gl: "gb", device: "mobile" }`.

| Argument | Default | Purpose |
|---|---|---|
| `query` | required | The search, as typed into Google |
| `engine` | `google` | Other engines: `google_images`, `google_news`, `google_shopping`, `bing`, etc. |
| `gl` | `us` | Country code for geographic targeting |
| `hl` | `en` | UI language |
| `num` | 10 | Number of organic results (up to 100) |
| `device` | `desktop` | `desktop` \| `mobile` \| `tablet` — mobile SERPs often differ (different carousels, AI overview presence) |
| `location` | — | Physical location string (e.g. `"Austin, Texas"`) for localised results |
| `googleDomain` | `google.com` | TLD variant (`google.co.uk` for the UK, etc.) |

## Return shape (trimmed)

The plugin trims SerpAPI's raw response to the fields that matter for SEO work (the raw response is 30–50KB and blows the agent's context without helping analysis):

```json
{
  "query": "non toxic air freshener",
  "engine": "google",
  "gl": "us",
  "hl": "en",
  "device": "desktop",
  "total_results": 12300000,
  "time_taken": 0.47,
  "serp_features": ["ai_overview", "shopping", "people_also_ask", "videos"],
  "ai_overview": {
    "present": true,
    "block_count": 4,
    "sources": [ { "title": "...", "link": "https://..." } ]
  },
  "answer_box": null,
  "knowledge_graph": null,
  "organic_results": [
    { "position": 1, "title": "...", "link": "https://...", "displayed_link": "...", "snippet": "...", "source": "" }
  ],
  "shopping_results": [ { "position": 1, "title": "...", "link": "...", "source": "Target", "price": "$12.99" } ],
  "related_questions": [ { "question": "...", "snippet": "...", "link": "..." } ],
  "related_searches": ["...", "..."],
  "ad_count": 3
}
```

- `serp_features` — quick-read tag list of what features are showing on the SERP. Use this first to diagnose intent (a SERP with `shopping` + `ads` = commercial intent; one with `answer_box` + `people_also_ask` = informational).
- `ai_overview` — presence check. When `present: true`, clicks on organic results typically drop 30–60%, and its `sources` are your real competitors for visibility. `sources` is `null` when Google loads the overview separately: who it cites is unknown then, so never read it as "not cited".
- `organic_results[].source` — publisher hint (not always populated). Cross-reference with the `link` domain for a truer read.

## Common patterns

- **Why our page's CTR is low:** read `serp_features`, `ai_overview` and the top five `organic_results` for what ranks above us.
- **Commercial or informational:** compare shops with editorial sites in `organic_results`.
- **Content outline:** mine `related_questions` (People Also Ask).
- **Desktop against mobile:** two calls that differ only in `device`, each billed; compare `serp_features` and the top five.
- **AI Overview impact:** if `ai_overview.sources` lists pages and ours isn't one, that's a zero-click risk to prioritise.

## When to use vs not

- ✅ "Who's ranking for this query?" → `organic_results`.
- ✅ "Is Google showing an AI overview / shopping carousel / PAA?" → `serp_features`.
- ✅ "What does the mobile SERP look like vs. desktop?" → two calls, one per `device`.
- ✅ "What do users search for next?" → `related_searches`.
- ✅ "What questions should a piece of content answer?" → `related_questions` (PAA).
- ❌ "What's our traffic / CTR / indexing status?" — that's GSC, not SERP.
- ❌ "Tell me about X" — use web search. SerpAPI is SERP structure, not content synthesis.
- ❌ "Is this page fast?" — that's the [speed](speed.md) playbook.
