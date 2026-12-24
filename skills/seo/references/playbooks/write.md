# Write — a new page with a reason to exist (`/seo write <topic>`)

Goes from a topic to an approved brief to a draft. Needs no keys: Search Console and SerpAPI sharpen it, web search covers it.

## 1. One query, one intent

1. Settle the main query the page should answer, in the words people type. When the operator has no topic, take ideas from Search Console queries the site gets seen for without a page of its own.
2. Check whether the site already has that page (`gsc_query` with `dimensions: ["query", "page"]`, or a `site:` web search). If it does, switch to [improve](improve.md): a second page would compete with the first.
3. Look at the results (`serpapi_search` when the operator is fine with one billed search, otherwise web search). Note the format that wins (list, guide, comparison, product page), and the questions in `related_questions` and `related_searches`.

One page answers a query and its close variants. Google counts separate pages made for each variation, mainly to rank, as [scaled content abuse](https://developers.google.com/search/docs/essentials/spam-policies#scaled-content).

## 2. What this page adds

Read the top three results, then finish this sentence: *"None of these pages have ___."* Good answers are a test someone ran, original numbers or photos, a real customer's case, or a clear opinion with reasons.

Most of these come from the operator, so ask for them: what they've tried, seen, measured or disagree with. If nobody can finish the sentence, say so and recommend not writing the page. A summary of what already ranks is what Google calls [commodity content](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide#create-valuable-content).

## 3. The brief

Show this and wait for a yes:

- **Query and intent**, and who is asking
- **What it adds**, the sentence from step 2
- **Format**, and why the results call for it
- **Outline:** each heading with the point it makes
- **Sources** to cite, primary ones first
- **Title:** two or three options, by [improve](improve.md)'s title rules
- **Links:** at least three existing pages that should link to it, and where it should send the reader next

## 4. The draft

- Answer the query in the opening, then earn the detail.
- Write in the site's voice: read two of its best pages first.
- Recommendations carry drawbacks as well as benefits, and a paid link is disclosed beside the recommendation.
- Use a table for a comparison and numbered steps for a process. Don't pad to a length.
- Finish with the humanizer skill.

Run the [review](review.md) checks, fix what they find, and save the draft [where drafts go](../../SKILL.md#where-drafts-go).

## 5. Launch list

Put this at the end of the draft file, filled in for the page:

- [ ] Title and description unique on the site
- [ ] The three or more pages that link to it are updated
- [ ] In the sitemap, its canonical points to itself, no `noindex`
- [ ] The main text is in the page's HTML, not added by a script
- [ ] Structured data only where Google supports the type
- [ ] Every `[needs source]` and `[your experience]` mark resolved
- [ ] Indexing requested once in Search Console
