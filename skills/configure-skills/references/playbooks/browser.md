# Browser pack

## Set up

The Browser pack has two pieces, each independently activatable:
1. **Perplexity (optional upgrade)** — grant `web_search` permission + ensure `PERPLEXITY_API_KEY` placeholder. Search works without it through the host's built-in web search, no account needed; the key adds a date and a page snippet on every result, official sources ranked higher, and recency, domain and country filters.
2. **Playwright + browser-flows** — grant `browser_{screenshot,pdf,record}` + `browser_flows` permissions (no key; Chromium runs locally).

Neither is pre-granted by `/init` anymore — they only land when the user activates the matching piece.

**(1) Perplexity** — `mcp__plugin_agentlayer_agent__web_search`.

`AskUserQuestion`:

> **Upgrade web search with Perplexity?**
> Search already works without an account, through your host's built-in web search. A Perplexity key adds a date and a page snippet on every result, ranks official sources higher, and filters by recency, domain and country. Yes adds `mcp__plugin_agentlayer_agent__web_search` to `permissions.allow` and ensures `.state/secrets/.env` exists; you add the `PERPLEXITY_API_KEY=<value>` line in your editor afterwards (sign up at https://perplexity.ai/settings/api). Until you do, search keeps using the built-in one.
>
> - Yes — grant permission + ensure placeholder
> - Skip (no permission grant, no placeholder)

If yes:
- Add `mcp__plugin_agentlayer_agent__web_search` to `permissions.allow` via §E.
- Ensure the secret store exists via §D.1 and tell the user to add a `PERPLEXITY_API_KEY=<value>` line to `.state/secrets/.env` (Claude doesn't read/write the gated file).
- **Do not** ask the user to paste the key value.
- **Do not** touch `$MCP_FILE` — `web_search` lives inside the `agent` MCP server, not a separate project-registered server.

**(2) Playwright + browser-flows** — the `browser_{screenshot,pdf,markdown,record}` capture tools and `browser_flows` (runs pluggable browser flows in a visible browser; same bundled Chromium, no API key).

`AskUserQuestion`:

> **Activate Playwright + browser-flows?**
> Adds the browser capture tools and `browser_flows` to `permissions.allow`. No API key needed — Chromium runs locally from the plugin's bundled install.
>
> - Yes — grant permissions
> - Skip

If yes: add `browser_screenshot`, `browser_pdf`, `browser_markdown`, `browser_record`, `browser_flows`, and `web_read` to `permissions.allow` via §E.

Then verify the chromium binary is in place (the plugin's postinstall handles this):

```bash
bunx playwright --version 2>&1 || echo "PLAYWRIGHT_MISSING"
```

If `PLAYWRIGHT_MISSING`, tell the user:

```
Playwright isn't on the path — finish the plugin's initial install:
  cd <plugin root> && bun install
If chromium download fails (macOS sandbox/XPC walls), run that command in a normal terminal outside Claude Code.
```

**Linux / WSL2 only — install the system libraries.** The chromium *binary* downloads fine, but on a fresh Linux distro (including WSL2) it links against system shared libs (`libnss3`, `libgbm1`, `libasound2`, …) that aren't installed by default and don't ship with the OS the way they do on macOS. Without them the binary is present but `chromium.launch()` fails at runtime with a missing-`.so` error. This step can't run in postinstall (it needs `sudo`), so on `wsl`/`linux` homes tell the user to run it once:

```
sudo <plugin root>/node_modules/.bin/playwright install-deps chromium
```

(Skip this on macOS — the libraries are part of the OS there.)

After both pieces processed, print Browser pack summary.

## Remove

- Revoke Browser-gated MCP tool grants from `permissions.allow` (§E remove helper): `web_search`, `web_read`, `browser_screenshot`, `browser_pdf`, `browser_markdown`, `browser_record`, `browser_flows`. Always-on core stays.
- `AskUserQuestion`: "Remove `PERPLEXITY_API_KEY` from `.state/secrets/.env`?" (Yes/No). If yes, tell the user to delete that line in their editor (§D.1 — Claude can't edit the gated file).
- Do **not** touch `$MCP_FILE` — `web_search` lives inside the `agent` MCP server, not a project-registered server.
- Remind user: playwright + chromium stay installed (part of plugin base deps); only the permission grants get removed.
