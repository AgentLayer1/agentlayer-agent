# Search pack

## Set up

Gives the agent `web_search` through Perplexity. Search already works without it, through your host's built-in web search, with no account. A Perplexity key adds a date and a page snippet on every result, ranks official sources higher, and filters by recency, site and country. The research, ask and briefing skills use it when it's there.

A heartbeat that runs on Codex has no built-in search, so there the key is what gives the briefs their web news and the scout its web lenses. Recommend Perplexity. An operator who wants a free start there can use a SerpAPI key instead (https://serpapi.com has a free plan): the heartbeat's jobs then ask Google through it, with fewer dates. Every other session leaves that key alone and searches with its host. With both keys set, Perplexity is used.

**(1) The account and the key.** Skip what the operator already has; the setup guide may have walked them through it.

```
1. Sign up at https://perplexity.ai (any plan works for the API).
2. Open https://perplexity.ai/settings/api.
3. Add API credits: the API is billed per use, separately from a Perplexity subscription.
4. Generate an API key and copy it.
```

**(2) Grant** via §E: `mcp__plugin_agentlayer_agent__web_search`. Do **not** touch `$MCP_FILE`: `web_search` lives inside the `agent` MCP server.

**(3) The key line.** Following §D.1, tell the operator to add `PERPLEXITY_API_KEY=<their key>` (or `SERPAPI_KEY=<their key>`, when they chose that) to `.state/secrets/.env` in their editor. Never ask for the key in chat, and never read or write the gated file.

**(4) Summary:**

```
✅ Search pack activated.

Tool permission:   web_search
Key:               <PERPLEXITY_API_KEY, or SERPAPI_KEY> in .state/secrets/.env (you add the line)

Until a Perplexity key is in, your sessions keep using your host's built-in web search.
Check with: "search the web for <something recent>", or with only a SerpAPI key, the next brief.
```

## Remove

- Revoke `web_search` from `permissions.allow` (§E remove helper). Search falls back to the host's built-in web search.
- A SerpAPI key stays: the SEO pack uses it too.
- `AskUserQuestion`: "Remove `PERPLEXITY_API_KEY` from `.state/secrets/.env`?" (Yes/No). If yes, tell the operator to delete that line in their editor (§D.1: the gated file is theirs to edit).
