# Improve — get more from a page that already ranks (`/seo improve <url>`)

Finds why the results above a page win, then drafts the smallest change that closes the gap. The draft is a file; the operator publishes it.

Works from a URL, an audit finding, or nothing. With Search Console the diagnosis is measured; without it, say that it rests on the page and the results alone.

## 1. Pick the page

Skip this when the operator named one. Otherwise take the page findings of the site's latest audit when it's under a month old, or run the [console](console.md) playbook's **Underperforming pages** and **Opportunities**. Offer the best three, by what a click is worth to the business and not only by impressions, and let the operator pick.

## 2. Check that it's one page's job

In the site's query and page rows (`gsc_query` with `dimensions: ["query", "page"]`), look for a second page getting impressions for the main query. Two pages trading places for one query hold each other back: name the one that should own it, list what to move over from the other, and propose a redirect.

## 3. See why the others win

1. Read the page as published, then its queries (`gsc_query` with `page` set).
2. Get the results for the main query: one `serpapi_search`, which is billed, so one per page. Without the key, use web search and say the order isn't Google's.
3. Read the top three. For each, write down one concrete reason it wins:
   - **Intent:** it answers the question asked; ours answers the one next to it.
   - **Missing part:** it covers something ours skips. People Also Ask and the headings the top pages share show what searchers expect.
   - **Freshness:** its facts, prices or screenshots are current.
   - **Format:** it has the table, steps or tool the query calls for.
   - **Authority:** nothing on the page explains it.

Ignore word counts. A part that all three cover is expected; a part none of them covers is the best chance to stand out.

## 4. Choose the smallest change

| What step 3 found | Do |
|---|---|
| A top-five page that isn't clicked | Title and description only, so the effect can be read |
| One or two missing or stale parts | Add or update those parts, leave the rest |
| The query wants a different kind of page | Rewrite it, or hand over to [write](write.md); ask first |
| Only authority | Stop. Say the page is fine and links are the limit |

## 5. Draft it

**Title.** The query's words first, then the reason to click (a number, an outcome, who it's for), the brand last. Google sets no length limit but cuts titles to the screen's width, so the first 50 characters carry the meaning. It rewrites titles that are out of date, repeated across pages, stuffed with keywords or at odds with the page ([title links](https://developers.google.com/search/docs/appearance/title-link)). A year, a number or "free" goes in only when the page delivers it. Give two or three options.

**Description.** One or two sentences saying what the reader gets. Unique to the page.

**Text.** Answer the query in the first two sentences, then expand. Match the site's voice.

**Internal links.** Name the site's strongest related pages that should link here, with the anchor text for each.

**Structured data.** Suggest a type only when Google's [current list](https://developers.google.com/search/docs/appearance/structured-data/search-gallery) has it and the page shows the same facts. FAQ results are gone from Google since 7 May 2026, and how-to results since 2023. `curl` can miss markup that a script adds, so check `gsc_inspect`'s `richResultsResult` before calling it missing.

**Keep what works.** The URL, the heading anchors, and the sections that bring in their own queries stay. The visible "updated" date changes only with a real change to the content.

## 6. Hand it over

Save the draft [where drafts go](../../SKILL.md#where-drafts-go), shaped like this:

```markdown
# <page> — improvement draft

**Today:** position <n>, <n> impressions, <n>% CTR for "<query>" (<start> to <end>)
**Why others win:** <one line>
**Change:** <title only | add/update parts | rewrite>

## Title and description
<options, with the current ones for comparison>

## Text
<each part marked New, Changed or Remove, ready to paste>

## Links to add
<from page → anchor text>

## Before publishing
<every mark left for the operator>
```

Run the [review](review.md) checks on the new text and fix what they find. Then offer a task to compare the same numbers four weeks after it goes live, and advise against touching the page again before that. If two rounds move nothing, the limit is intent or authority, not wording.

Never promise a position or a traffic number.
