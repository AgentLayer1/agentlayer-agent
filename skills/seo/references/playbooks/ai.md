# AI — can AI search read and cite the site? (`/seo ai <site>`)

Checks whether AI search can reach the site, who it cites today, and what to change. Step 1 needs no keys.

**Facts below were checked on 2026-12-24.** This area changes monthly: when that date is over six months old, reopen the linked pages before relying on them.

## What the makers say

- **Google** (AI Overviews, AI Mode): ordinary SEO, nothing special. A page needs to be indexed and allowed a snippet, and the site must not have opted out under [Search Console → Settings → Search generative AI](https://support.google.com/webmasters/answer/16908024) (sites are in by default). `llms.txt`, splitting text into chunks, writing for AI and extra structured data [aren't needed](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide#mythbusting).
- **ChatGPT, Claude, Perplexity:** each has its own search crawler, below. None of their crawler pages asks for an `llms.txt`.

Tell the operator so when they ask for "GEO" or "AEO" tricks. Published percentages for such tricks come mostly from vendors or lab setups, so never quote one as a forecast.

## 1. Can they get in?

| Maker | Search crawler | Fetches a page a user asked about | Training only |
|---|---|---|---|
| [OpenAI](https://developers.openai.com/api/docs/bots) | `OAI-SearchBot` | `ChatGPT-User` | `GPTBot` |
| [Anthropic](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler) | `Claude-SearchBot` | `Claude-User` | `ClaudeBot` |
| [Perplexity](https://docs.perplexity.ai/docs/resources/perplexity-crawlers) | `PerplexityBot` | `Perplexity-User` | none |
| Google | `Googlebot` | | `Google-Extended`, a robots.txt name with no crawler of its own |

1. **Rules.** Read `<site>/robots.txt` with `curl -f`. A 404 means everything is allowed, and a server error means crawlers may stay away ([RFC 9309](https://www.rfc-editor.org/rfc/rfc9309.html#section-2.3.1)). A group naming a crawler replaces the `*` group for it, so read the group each one really gets. Blocking a training crawler is a legitimate choice and doesn't block search: report it, don't call it a fault.
2. **Firewall.** Fetch one important page as a browser, then as each search crawler:

   ```bash
   curl -sS -o /dev/null -L --max-time 15 -A "Mozilla/5.0 (compatible; OAI-SearchBot/1.4; +https://openai.com/searchbot)" -w '%{http_code}\n' "<url>"
   ```

   A 403 or a challenge page only for the crawler suggests a block. It isn't proof, since real crawlers come from published addresses this machine doesn't have: the operator confirms it in the firewall's bot settings or logs. Only probe a site the operator runs.
3. **Text.** `curl` the page and look for its main text in the HTML. Google runs scripts; don't count on the others doing so.
4. **Google.** `gsc_inspect` for indexing, and ask the operator to check the opt-out setting linked above.

Fix anything here first: the rest of this playbook doesn't matter to a crawler that can't read the page.

## 2. Who gets cited?

Write 5 to 10 questions a customer would really ask, from "how do I…" through "best … for …" to the brand's own name and price. Leave out glossary questions that never lead to a sale. Agree the list, and how many billed searches it takes, before running it.

| Where | How | What it shows |
|---|---|---|
| Google AI Overview | `serpapi_search`, `ai_overview.sources` | The pages cited. `null` means the sources weren't in the response, so it's unknown, not "not cited" |
| ChatGPT, Claude, Gemini, Perplexity | The operator asks each in a fresh chat and pastes the answers back | What it says and links |
| Google, over time | The Generative AI report in Search Console, in the browser | The site's own clicks and impressions |

Answers change from run to run. One run is an example: say how many there were, and never turn it into a share.

## 3. What to do about it

| Finding | Do |
|---|---|
| It says something wrong about the business | Fix or add the page that should state that fact plainly |
| A competitor's page is cited | Read it, name what it has that ours lacks, then [improve](improve.md) ours |
| Reviews, forums or videos are cited | Make the business's real profiles there accurate, and earn mentions honestly. Google calls bought or fake ones unhelpful, and its spam systems target them |
| Nobody good is cited | A gap: [write](write.md) the page, if there's something first-hand to say |

## Reply

Access problems first, then a table of question, who was cited and whether we were, then at most five actions, best first. Label each line **measured** (fetched or in Search Console), **seen once** (an answer), or **guess**. Save it [where drafts go](../../SKILL.md#where-drafts-go).
