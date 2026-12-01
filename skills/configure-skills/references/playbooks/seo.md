# SEO pack

## Set up

**Tool-name prefix convention** — important: the plugin bundles a single MCP server (`agent`), so all its tools use the **plugin-namespaced** prefix `mcp__plugin_agentlayer_agent__<tool>` (e.g., `mcp__plugin_agentlayer_agent__serpapi_search`, `mcp__plugin_agentlayer_agent__web_search`). The shorter `mcp__agent__<tool>` form looks correct but won't match anything at runtime — Claude Code prefixes plugin-provided servers with `plugin_<plugin-name>_<server-name>`. Tools from servers registered in `<HOME>/.mcp.json` use the plain `mcp__<server>__<tool>` form — the Xcode pack is the one first-party pack that registers there, so its grants read `mcp__xcode__<tool>`. The "Permissions to grant" column below uses the correct form for each.

| Capability (`seo` playbook) | Backed by | Required key(s) | Extra permission to grant |
|---|---|---|---|
| SERP (`serp`): live Google results | `mcp__plugin_agentlayer_agent__serpapi_search` | `SERPAPI_KEY` (https://serpapi.com) | _granted by this SEO walk_ |
| Rank (`rank`): domain authority | `mcp__plugin_agentlayer_agent__open_page_rank` | `OPENPAGERANK_API_KEY` (https://openpagerank.com) | _granted by this SEO walk_ |
| Search Console (`console`): queries and indexing | `mcp__plugin_agentlayer_agent__gsc_*` | Google OAuth + `GSC_SITE_URL` | _granted by this SEO walk_ |
| PageSpeed (`speed`): Core Web Vitals | `mcp__plugin_agentlayer_agent__page_speed_*` | Google OAuth (shared with Search Console) | _granted by this SEO walk_ |
| Audit (`audit`) | the tools above | shares the keys above | nothing extra |
| the `wordpress-rest` skill | direct `curl` | none | `Bash(curl https://<host>/*)` + `Bash(curl * https://<host>/*)`, where `<host>` is derived from `GSC_SITE_URL`. Only granted if Search Console was configured this run (so `GSC_SITE_URL` is set). Otherwise curl confirms per-call. |

**`/agentlayer:init` only pre-grants the always-on core MCP tools** — `ping`, `compile_*`, `task_*`, `links_rewrite`, `memory_prune`. The SEO-gated tools (`serpapi_search`, `open_page_rank`, `gsc_*`, `page_speed_*`, `google_auth`) land in `permissions.allow` only when this SEO walk runs, and only if the user activates the pack (no per-call confirm prompts after that).

The walk handles these tasks per capability:
1. Add SEO-gated MCP tool grants to `$PROJECT_SETTINGS` → `permissions.allow` (§E).
2. Ensure the secret store exists and tell the user which lines to add: the **secret** keys `SERPAPI_KEY` + `OPENPAGERANK_API_KEY` → `.state/secrets/.env` (§D.1 — Claude can't read/edit the gated file; the user adds the lines); the **non-secret** `GSC_SITE_URL` → `$SETTINGS_FILE` `env` (§D.2, Claude-writable). Never overwrite a filled value.
3. Surface the Google OAuth file-drop flow (no value passes through chat).
4. If `GSC_SITE_URL` is set, add host-scoped curl grants for `wordpress-rest` (locked to the user's actual site, not blanket `Bash(curl *)`).

> **Never prompt for API key values in chat.** Even with the session-capture redaction hook, pasted keys touch the transcript and the Anthropic API. The walk surfaces *which keys are needed* and *where to fill them* (secrets → `.state/secrets/.env`; `GSC_SITE_URL` → `settings.local.json` `env`); the user fills the value via editor. The session-capture redactor (exact-match against `.state/secrets/.env` values, plus known prefixes `pplx-…`, `sk-…`, `AIza…`) is a defense-in-depth net, not a license to ask.

Walk the 4 capabilities that *need keys* one at a time (SERP, Rank, Search Console, PageSpeed). For each, `AskUserQuestion`:

> **Activate `<capability>`?**
> Description: `<its one-line summary from the table above>`
> Requires: `<key name(s)>` — secrets go in `.state/secrets/.env`, `GSC_SITE_URL` in `.claude/settings.local.json` (you fill after init via editor)
>
> - Yes — grant tool permissions + ensure placeholder exists
> - Skip (no permission grant, no placeholder)

If yes:
- For secret keys (`SERPAPI_KEY`, `OPENPAGERANK_API_KEY`): ensure the secret store exists (§D.1) and surface the `KEY=value` lines for the user to add in their editor. Claude doesn't read or write the gated file's contents. **Don't ask the user to paste the value.**
- For `GSC_SITE_URL` (non-secret): ensure it exists in `$SETTINGS_FILE` `env` (§D.2), empty if missing.
- For Google OAuth: walk the user through obtaining a client JSON, then placing it. Surface these steps verbatim:
  1. Open [Google Cloud Console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials).
  2. Pick (or create) a project. Under **Library**, enable the **Search Console API** and **PageSpeed Insights API**.
  3. **Credentials** → **Create Credentials** → **OAuth client ID** → application type **Desktop app** → Create → download the JSON.
  4. Move the file to `$HOME_DIR/.state/secrets/google/google-oauth-client.json` (`mkdir -p` the dir if missing).
  5. Set `GSC_SITE_URL` in `$SETTINGS_FILE` env block via editor.
  6. Inside Claude Code (after relaunch), run `mcp__plugin_agentlayer_agent__google_auth`. A browser tab opens, the user grants access, the refresh token is minted and persisted alongside the client JSON.

  After that, all `gsc_*` and `page_speed_*` tools work without re-prompting.

- Grant the matching MCP tool entries to `permissions.allow` via §E. Granular mapping:
  - SERP → `mcp__plugin_agentlayer_agent__serpapi_search`
  - Rank → `mcp__plugin_agentlayer_agent__open_page_rank`
  - Search Console → `mcp__plugin_agentlayer_agent__gsc_inspect`, `gsc_query`, `gsc_sites`, `google_auth`
  - PageSpeed → `mcp__plugin_agentlayer_agent__page_speed_audit`, `page_speed_psi`, `google_auth` (deduped if Search Console also chosen)

**For `wordpress-rest`:** if `GSC_SITE_URL` was set this run (the user configured Search Console), derive the bare host and grant two scoped curl patterns via §E. This lets `wordpress-rest` call the user's own WP REST endpoints without re-prompting, without authorising curl to arbitrary hosts. Pure-prompt third-party SEO/content skills (e.g., `content-quality-auditor`, `seo-content-writer`) are NOT bundled with this plugin — install them with the [libraries](libraries.md) playbook if you want them.

```bash
# Normalise GSC_SITE_URL into a bare host. Handles both forms GSC accepts:
#   "sc-domain:example.com"   → "example.com"
#   "https://example.com/"    → "example.com"
HOST="${GSC_SITE_URL#sc-domain:}"
HOST="${HOST#https://}"
HOST="${HOST#http://}"
HOST="${HOST%%/*}"
```

Then via §E, add to `$PROJECT_SETTINGS` → `permissions.allow`:
- `Bash(curl https://<HOST>/*)` — naked curl invocation
- `Bash(curl * https://<HOST>/*)` — curl with one or more flags before the URL (e.g. `curl -sS -f https://<HOST>/wp-json/...`)

If `GSC_SITE_URL` is NOT set (user skipped Search Console), skip the curl grant — wordpress-rest's calls will confirm per-call and the user can "Always allow" the specific pattern manually.

After all keyed capabilities are processed, print a summary:

```
✅ SEO pack activated.

Tool permissions granted:  <list of MCP tools added to settings.json>
Secret lines to add:       SERPAPI_KEY, OPENPAGERANK_API_KEY  (add to .state/secrets/.env)
Config placeholder ready:  GSC_SITE_URL  (in .claude/settings.local.json)
Google OAuth:              <pending: drop client JSON to .state/secrets/google/google-oauth-client.json, then run `mcp__plugin_agentlayer_agent__google_auth` after relaunch>

Fill SERPAPI_KEY + OPENPAGERANK_API_KEY in <HOME>/.state/secrets/.env, GSC_SITE_URL in <HOME>/.claude/settings.local.json — never paste them into chat.
```

## Remove

- Revoke SEO-gated MCP tool grants from `$PROJECT_SETTINGS` → `permissions.allow` (§E remove helper): `serpapi_search`, `open_page_rank`, `gsc_inspect`, `gsc_query`, `gsc_sites`, `page_speed_audit`, `page_speed_psi`, `google_auth`. These were added by the SEO activation walk; the always-on core (`ping`, `compile_*`, `task_*`, `links_rewrite`, `memory_prune`) stays.
- Revoke any `Bash(curl https://<host>/*)` or `Bash(curl * https://<host>/*)` entries — those were the host-scoped curl grants written when SEO was activated. To know which host, read `GSC_SITE_URL` from `$SETTINGS_FILE` before deciding (next step) and normalise the same way the configure flow did. If `GSC_SITE_URL` is already empty, fall back to scanning `permissions.allow` for any `Bash(curl *)` entry and ask the user before removing.
- `AskUserQuestion`: "Also remove `SERPAPI_KEY`, `OPENPAGERANK_API_KEY` (from `.state/secrets/.env`) and `GSC_SITE_URL` (from `settings.local.json`)?" (Yes/No)
- If yes: tell the user to delete the `SERPAPI_KEY` + `OPENPAGERANK_API_KEY` lines from `.state/secrets/.env` in their editor (§D.1 — Claude can't edit the gated file), and delete `GSC_SITE_URL` from `$SETTINGS_FILE` `env` directly (§D.2 remove, Claude-writable).
