---
name: configure-skills
description: Set up, change or remove the agent's optional packs (Browser, SEO, Notes, GitHub, Database, API, Xcode, Codex, Antigravity, Helpdesk, App Store, Slack, cmux, Finances, Third-party libraries, Remote MCP servers), starting from what this home already has. Pack skills ship with the plugin; this wires up their API keys, MCP servers, database connections, coding rules and tool permissions. Invoked at the end of /agentlayer:init or any time after. Triggers on "set up the SEO pack", "add my SerpAPI key", "configure a pack", "turn off the database pack", or /configure-skills.
allowed-tools: Read, Write, Edit, AskUserQuestion, mcp__plugin_agentlayer_agent__codex_setup, Bash(mkdir *), Bash(cat *), Bash(cp *), Bash(ls *), Bash(rm *), Bash(rmdir *), Bash(bunx skills *), Bash(test *), Bash(head *), Bash(command -v *), Bash(bun -e *), Bash(sw_vers *), Bash(xcode-select -p), Bash(xcodebuild -version), Bash(xcrun -f *), Bash(xcrun mcp-server status), Bash(bun *src/cli.ts notes public*), Bash(bun *skills/finances/scripts/*), Bash(bun *skills/init/scripts/*-user-config.ts *)
---

# Configure Skills

> **Plugin root.** Claude Code fills in `CLAUDE_PLUGIN_ROOT`; Codex leaves it unset. Under Codex, read every `CLAUDE_PLUGIN_ROOT` path in this skill and its playbooks as the plugin root the session context names, or, in a session without one, as this skill's base directory two levels up (the `<skill>` block's `<path>`).

This skill manages the agent's optional packs. It starts from what this home already has (the `packs_status` tool), then installs what's new, finishes or changes what's set up, or takes a pack out. A pack's walk writes its keys' place, registers its MCP server, sets up its connections, seeds its rules and grants its tool permissions; the pack's skills themselves already ship with the plugin.

> **What this skill does NOT do:** copy pack skills around. The `seo` skill, `wordpress-rest` (and the Browser pack's underlying MCP tools) are part of the plugin itself, `<plugin>/skills/*` auto-loads when the plugin is enabled. Configuring a pack means setting up the keys/servers/permissions those skills need to actually work. For authoring brand-new custom skills, use Claude Code's native `skill-creator` plugin (the agent does not duplicate that surface). Third-party skill libraries install via skills.sh (Section F).

---

## Step 0 — Resolve paths

```bash
HOME_DIR="${AGENT_HOME:-$PWD}"
[ -f "$HOME_DIR/.state/version.json" ] || [ -f "$HOME_DIR/.state/knowledge.json" ] || echo "NOT_AN_AGENT_HOME: $HOME_DIR"
# NOT_AN_AGENT_HOME → STOP before any write: no marked .state/ data dir means
# this isn't this agent's scaffolded home. Tell the operator to set AGENT_HOME
# or relaunch from the agent home (or run /agentlayer:init first on a fresh machine).
SKILLS_DIR="$HOME_DIR/.claude/skills"
PROJECT_SETTINGS="$HOME_DIR/.claude/settings.json"
SETTINGS_FILE="$HOME_DIR/.claude/settings.local.json"
SECRETS_ENV="$HOME_DIR/.state/secrets/.env"
MCP_FILE="$HOME_DIR/.mcp.json"

mkdir -p "$HOME_DIR/.claude"
```

**File-purpose summary** (wrong file = leaked secrets or unportable config):

- `$PROJECT_SETTINGS` → permission allow-list (so configured tools don't trigger a confirm prompt on each use). Committable, non-secret.
- `$SECRETS_ENV` → **API keys + DB connection strings** (dotenv `KEY=value` lines), `.state/secrets/.env`. 0600, deny-gated, gitignored; the agent's config loader surfaces these into `process.env` at boot. This is where every credential goes.
- `$SETTINGS_FILE` → **private** runtime config in an `env` block (`AGENT_CODE_PATH`, `AGENT_GIT_REPOS`, `GSC_SITE_URL`, `MARKDOWN_URL`, tunables). Plant HOME-scoped keys under the shared `AGENT_*` names, the only ones the plugin reads. Gitignored because it's machine-local, **not** because it's a secrets store — credentials never go here. `GSC_SITE_URL` lives here because it's a site URL (not a credential) that Bash-based SEO skills read from the environment.
- `$MCP_FILE` → `<HOME>/.mcp.json` at the project root (NOT inside `.claude/`). Claude Code reads project MCP servers from this exact location. A file at `.claude/mcp.json` is silently ignored.
- `$SKILLS_DIR` → where third-party skill libraries (Section F) land. Pack skills do NOT live here, they live in the plugin source.

The `NOT_AN_AGENT_HOME` probe above is the only setup check — don't add a second one keyed
on the manual's filename: a missing manual doesn't make a home uninitialized, and telling that
operator to run init would offer to overwrite the identity files they already have.
The data dir is the marker; it is the same one the resolver and every runtime guard use.

---

## Step 1 — See what's set up, then pick a branch

Call `packs_status` and keep the rows with `available: true` (a pack this machine can't run is never shown, such as Xcode off a Mac, or Codex and Antigravity where their CLI isn't installed). Open with one line from their `state`, for example:

> ✅ 5 set up · ◐ 1 half-done · ○ 8 you can add

When the operator already named a pack or a branch ("set up the SEO pack", "add my SerpAPI key", "turn off the database pack"), go straight to that pack's walk or removal. Otherwise `AskUserQuestion` (single-select), leaving out a branch with no rows:

> **What would you like to do?**
> - **Install something new** (the `new` rows)
> - **Finish or change what's set up** (the `partial` and `ready` rows)
> - **Remove a pack** (the `ready` and `partial` rows whose `removable` is true)
> - Cancel

## Step 2 — The table

Show the branch's rows as one table per `group`, in the order the tool returns them, numbered across groups so every number is unique:

```markdown
**Web & research**

| # | Pack | What it gives you | Status |
|---|---|---|---|
| 1 | Browser ★ | screenshots, PDFs and page text from any site, … | ○ new |
| 2 | SEO | site audits, Search Console, PageSpeed, … | ◐ needs: SerpAPI key |

**Code**

| # | Pack | What it gives you | Status |
|---|---|---|---|
| 3 | GitHub ★ | PRs, issues and CI runs: … | ✅ set up |
```

- **Pack** is the row's `label`, with ★ when its `recommended` is true.
- **What it gives you** is the row's `blurb`, word for word.
- **Status** is `○ new`, `◐ needs: <missing>` for a half-done pack, or `✅ set up`, followed by `· optional: <optional>` when that list isn't empty.
- Leave out a group with no rows in this branch.

Then ask in one line: *"Reply with the numbers (`2, 5`), a group (`all of Code`), `recommended`, or `none`."*

Run the picked rows in table order:

- **Install, or finish a half-done pack:** run the section the row's `walk` names (`A.2a`…`A.2n`, `B`, `F`). For a half-done pack, start by saying what's missing and skip the steps whose part is already there.
- **Change a set-up pack:** before its walk, `AskUserQuestion`: **Update a key or setting**, **Add another connection** (Database, Helpdesk, GitHub token per owner, Remote MCP server, only where the walk supports more than one), **Re-run the whole walk**, or Cancel. Then do only that part of the walk.
- **Remove:** run the row's `**<label> deconfigure:**` entry in §C.2.

Nothing picked returns to Step 1. After the last walk, call `packs_status` again and show the rows that changed, old status → new.

For authoring a brand-new skill (not in this plugin and not on skills.sh), use Claude Code's native [`skill-creator`](https://github.com/anthropics/claude-plugins-official) plugin; the agent does not duplicate that surface.

---

## Section A — Pack walks

### A.2a — SEO pack walk

**Tool-name prefix convention** — important: the plugin bundles a single MCP server (`agent`), so all its tools use the **plugin-namespaced** prefix `mcp__plugin_agentlayer_agent__<tool>` (e.g., `mcp__plugin_agentlayer_agent__serpapi_search`, `mcp__plugin_agentlayer_agent__web_search`). The shorter `mcp__agent__<tool>` form looks correct but won't match anything at runtime — Claude Code prefixes plugin-provided servers with `plugin_<plugin-name>_<server-name>`. Tools from servers registered in `<HOME>/.mcp.json` use the plain `mcp__<server>__<tool>` form — the Xcode pack (A.2f) is the one first-party pack that registers there, so its grants read `mcp__xcode__<tool>`. The "Permissions to grant" column below uses the correct form for each.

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

**For `wordpress-rest`:** if `GSC_SITE_URL` was set this run (the user configured Search Console), derive the bare host and grant two scoped curl patterns via §E. This lets `wordpress-rest` call the user's own WP REST endpoints without re-prompting, without authorising curl to arbitrary hosts. Pure-prompt third-party SEO/content skills (e.g., `content-quality-auditor`, `seo-content-writer`) are NOT bundled with this plugin — install them via Section F if you want them.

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

### A.2b — Browser pack walk

The Browser pack has two pieces, each independently activatable:
1. **Perplexity (optional)** — grant `web_search` permission + ensure `PERPLEXITY_API_KEY` placeholder. Without it, the briefings search through the host's built-in web search; the key adds recency, domain and country filters and dated results.
2. **Playwright + browser-flows** — grant `browser_{screenshot,pdf,record}` + `browser_flows` permissions (no key; Chromium runs locally).

Neither is pre-granted by `/init` anymore — they only land when the user activates the matching piece.

**(1) Perplexity** — `mcp__plugin_agentlayer_agent__web_search`.

`AskUserQuestion`:

> **Activate Perplexity search?**
> Adds `mcp__plugin_agentlayer_agent__web_search` to `permissions.allow` and ensures `.state/secrets/.env` exists. You add the `PERPLEXITY_API_KEY=<value>` line via your editor after this completes (sign up at https://perplexity.ai/settings/api). Optional: until you fill it, the tool returns "missing env var" and briefings use the host's built-in web search, which has no recency or country filter.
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
  cd ${CLAUDE_PLUGIN_ROOT} && bun install
If chromium download fails (macOS sandbox/XPC walls), run that command in a normal terminal outside Claude Code.
```

**Linux / WSL2 only — install the system libraries.** The chromium *binary* downloads fine, but on a fresh Linux distro (including WSL2) it links against system shared libs (`libnss3`, `libgbm1`, `libasound2`, …) that aren't installed by default and don't ship with the OS the way they do on macOS. Without them the binary is present but `chromium.launch()` fails at runtime with a missing-`.so` error. This step can't run in postinstall (it needs `sudo`), so on `wsl`/`linux` homes tell the user to run it once:

```
sudo ${CLAUDE_PLUGIN_ROOT}/node_modules/.bin/playwright install-deps chromium
```

(Skip this on macOS — the libraries are part of the OS there.)

After both pieces processed, print Browser pack summary.

### A.2c — Database pack walk

Connects the agent to one or more Postgres databases. Three read-only MCP tools (`database_list`, `database_schema`, `database_query`) plus one write tool, `database_fork` (clones a database via `CREATE DATABASE ... TEMPLATE` so you can make risky schema changes off a scratch copy — local servers only, remote hosts refused), are bundled with the plugin; this walk grants their permissions and sets up an **arbitrary number** of connections. Each connection is an `AGENT_DB_<NAME>` line whose value is a Postgres connection string. The connection string carries credentials, so it is **sensitive** — it lives in `.state/secrets/.env` (loaded into the environment at boot, where the db tools discover it); the walk only ensures that store exists, and the user adds the `AGENT_DB_<NAME>=<connection string>` line in their editor, never in chat.

> **Never prompt for connection-string values in chat.** A Postgres URL embeds a password (`postgres://user:pass@host/db`). The walk collects connection *names* only and surfaces *which* `AGENT_DB_<NAME>` keys to fill in `<HOME>/.state/secrets/.env`. The session-capture redactor masks DB URLs (and exact-matches `.state/secrets/.env` values) as defense-in-depth, but the safe move is to keep the value off the wire entirely.

**(1) Grant the db tool permissions.** Add all four to `permissions.allow` via §E. The first three are read-only; `database_fork` is the one write tool — it only acts on a local server (remote hosts refused) and clones rather than mutating existing data, so granting it with the pack is fine:
- `mcp__plugin_agentlayer_agent__database_list`
- `mcp__plugin_agentlayer_agent__database_query`
- `mcp__plugin_agentlayer_agent__database_schema`
- `mcp__plugin_agentlayer_agent__database_fork`

**(2) Collect connection names.** `AskUserQuestion` (or free-text):

> **Which databases do you want to connect?**
> Give each a short connection name (lowercase, e.g. `app`, `analytics`, `local`). You can list several comma-separated, and add more later by re-running this walk. The name is just a label — you'll paste the actual connection string into your editor afterward.

For each name the user gives:
- Normalize it the way the tool resolves connections: upper-case and replace every non-alphanumeric character with `_`, then prefix `AGENT_DB_`. So `analytics` → `AGENT_DB_ANALYTICS`, `read-replica` → `AGENT_DB_READ_REPLICA`. (This matches `dbEnvKeyFor` in the plugin's `src/shared/env.ts`; the tool lowercases the suffix back to the connection name.)
- Ensure the secret store exists (§D.1) and tell the user to add an `AGENT_DB_<NAME>=<connection string>` line to `.state/secrets/.env` in their editor. Claude doesn't read/write the gated file, so re-running to add a connection just surfaces the line(s) to add — it never clobbers existing ones.

If the user adds zero connections, still grant the tool permissions and note that `database_list` will report none until they add an `AGENT_DB_<NAME>` env var.

**(3) Summary:**

```
✅ Database pack activated.

Tool permissions granted:  database_list, database_query, database_schema  (read-only) + database_fork  (local clone)
Connection lines to add:   AGENT_DB_<NAME1>, AGENT_DB_<NAME2>  (add to .state/secrets/.env)

Each line is a Postgres connection string, e.g.:
  AGENT_DB_APP=postgres://user:pass@localhost:5432/app_dev

Add these lines in <HOME>/.state/secrets/.env — never paste them into chat.
Relaunch Claude Code, then run database_list to confirm the agent sees them.
Add more connections any time by re-running this walk.
```

### A.2d — GitHub pack walk

Gives the agent GitHub access through eighteen MCP tools. Reads: list and view PRs and issues, review threads, diffs, and failing GitHub Actions runs with their failed-step logs. `github_fast_forward` fast-forwards the operator's local checkouts during sync, strictly forward-only, reporting rather than resolving anything dirty, diverged, or held by a worktree. Writes: open, edit, comment on and label issues (with screenshots or videos), open a PR from a pushed branch, replace a PR's title or description, and edit your own comments. The `engineer` skill's PR playbooks and the `adversarial-review` skill run on these tools. Nothing merges, closes, re-runs a workflow, or edits someone else's comment. The walk grants every tool except `github_pr_create`, which always asks; the token decides what a write may do, and a call the token isn't allowed gets a message naming the permission to add.

**Why tokens, not `gh auth login`:** the tools shell out to `gh` from inside the MCP server (which runs outside the Claude Code sandbox, where `gh`'s keychain TLS would otherwise fail), and a fine-grained token reaches the repos of **one** owner (an org or a user) only, while a `gh` login holds one active account at a time. So the tokens live in `.state/secrets/.env`, one per owner, and every tool picks the one for the repo it is called on:

1. `GITHUB_TOKEN_<OWNER>`: the owner's login uppercased, hyphens as underscores (`my-org` → `GITHUB_TOKEN_MY_ORG`).
2. `GITHUB_TOKEN`: optional catch-all for any owner without a key of its own (a single-owner home, or a classic token).
3. Neither: the operator's own `gh auth login`, if they have one (`github_fast_forward` skips that repo instead).

Each is a **secret**, so it follows the same editor-fill rule as every other credential.

> **Never prompt for the token value in chat.** A PAT is a credential; pasting it touches the transcript and the Anthropic API. This walk grants tool permissions, ensures `.state/secrets/.env` exists, and surfaces one `GITHUB_TOKEN_<OWNER>=` line per owner + minting steps. The user fills the values in their editor.

**(1) Grant the GitHub tool permissions.** Add these seventeen to `permissions.allow` via §E (not `github_pr_create`, which init lists in `permissions.ask`):

- `mcp__plugin_agentlayer_agent__github_fast_forward`
- `mcp__plugin_agentlayer_agent__github_pr_list`
- `mcp__plugin_agentlayer_agent__github_pr_view`
- `mcp__plugin_agentlayer_agent__github_pr_comments`
- `mcp__plugin_agentlayer_agent__github_pr_diff`
- `mcp__plugin_agentlayer_agent__github_pr_checks`
- `mcp__plugin_agentlayer_agent__github_run_list`
- `mcp__plugin_agentlayer_agent__github_run_view`
- `mcp__plugin_agentlayer_agent__github_run_log`
- `mcp__plugin_agentlayer_agent__github_issue_list`
- `mcp__plugin_agentlayer_agent__github_issue_view`
- `mcp__plugin_agentlayer_agent__github_sweep`
- `mcp__plugin_agentlayer_agent__github_issue_create`
- `mcp__plugin_agentlayer_agent__github_issue_comment`
- `mcp__plugin_agentlayer_agent__github_issue_update`
- `mcp__plugin_agentlayer_agent__github_pr_update`
- `mcp__plugin_agentlayer_agent__github_comment_update`

And add to `permissions.deny` (§E deny helper), so GitHub is reached only through these tools and never through `gh` in the agent's own shell:

```json
["Bash(gh)", "Bash(gh *)"]
```

The tools are the capability surface: each exposes what the pack chose to expose, under the token picked for that repo, and a shell `gh` would skip both. Deny wins over `ask` and `allow` in every permission mode. Nothing in the plugin runs `gh` from the shell; the MCP server's own `gh` calls run outside Bash and are untouched. The operator's own terminal is unaffected. A prefix rule doesn't catch `/opt/homebrew/bin/gh` or a script that calls gh, but such a call gets no token either: the secrets store is unreadable from the shell, and the sandbox breaks `gh`'s TLS.

**(2) Surface the PAT minting steps.** `AskUserQuestion`:

> **Activate GitHub?**
> Grants the `github_pr_*` / `github_issue_*` / `github_run_*` tool permissions, plus `github_fast_forward` — which fast-forwards your local checkouts' default branches during `/agentlayer:sync` (forward-only; never resolves a dirty, diverged, or worktree-held branch). Writes (issues, a PR's title and description) work only where your token allows them. Opening a PR asks you every time. Denies `gh` in the agent's own shell, so GitHub goes through these tools. Ensures `.state/secrets/.env` exists. You add one token line per repo owner via your editor after this completes. Until you do, the tools use your own `gh auth login` if you have one, and `github_fast_forward` reports the repo as not configured.
>
> - Yes — grant permissions + ensure placeholder
> - Skip (no permission grant, no placeholder)

If yes, **check `gh` before granting anything** — every tool in this pack shells out to it, so activating without it produces a pack that grants cleanly and then throws `gh CLI not found on PATH` the first time it's called:

```bash
command -v gh >/dev/null 2>&1 || echo "GH_MISSING"
```

On `GH_MISSING`, say so plainly and let the operator choose — don't silently proceed and don't hard-stop, since the PAT steps below are still worth doing while they're here:

> ⚠️ **`gh` isn't on your PATH.** Every GitHub-pack tool shells out to it, so they'll error until it's installed. It doesn't ship with Claude Code or this plugin — on macOS: `brew install gh` (needs [Homebrew](https://brew.sh)), otherwise [cli.github.com](https://cli.github.com).
>
> - Continue anyway — grant permissions + mint the PAT now, install `gh` after
> - Stop here — come back to `/agentlayer:configure-skills` once `gh` is installed

Then list the owners behind the configured checkouts, so the operator knows how many tokens to mint. For each path in `AGENT_CODE_PATH` and `AGENT_GIT_REPOS` (from `$SETTINGS_FILE` → `env`):

```bash
git -C "<path>" remote get-url origin
```

Take the owner out of each GitHub remote (`git@github.com:<owner>/<repo>.git` or `https://github.com/<owner>/<repo>`), dedupe, and map each to its key (`my-org` → `GITHUB_TOKEN_MY_ORG`). With no checkouts configured, ask which owners' repos the agent will read. One owner can use `GITHUB_TOKEN` instead; say so.

Then surface these steps verbatim, once per owner:

1. Open [GitHub → Settings → Developer settings → Fine-grained tokens](https://github.com/settings/tokens?type=beta).
2. **Generate new token.** Set **Resource owner** to that owner (your org, or your own account; self-approval is instant if you own the org). A fine-grained token reaches one owner's repos only, so repeat these steps for each owner.
3. **Repository access:** select the specific repos (or all repos under that owner) — keep it as tight as the work needs.
4. **Permissions → Repository permissions.** For reading, all **Read-only**: **Pull requests** · **Issues** · **Metadata** (required) · **Actions** · **Contents**. For writes, raise only what the agent should do in that owner's repos: **Issues: Read and write** to open, edit, comment on and label issues; **Pull requests: Read and write** to change a PR's title or description. Attaching screenshots or videos needs nothing more on the token; the person behind it needs the Write role on the repo. A token with only the reads keeps the pack read-only.
   - **Actions (Read)** is the one that covers workflow **runs**, logs, and artifacts — that's what "did this PR build pass / debug the red build" needs.
   - There is **no Checks permission** for fine-grained PATs — check runs are a GitHub App capability, absent from the docs' repository-permission list, so a PAT can never read them. Don't send the operator hunting for it. `github_pr_checks` reads `statusCheckRollup`, which mixes commit statuses with check runs, so it `403`s (`Resource not accessible by personal access token (node.statusCheckRollup.nodes.0)`) wherever CI reports as check runs — GitHub Actions does. **Commit statuses** is the lookalike in the picker and does *not* fix it: it covers only the legacy status half. Treat `github_pr_checks` as unavailable on a PAT and read build state from `github_run_list` / `github_run_view` under `Actions: Read` instead.
   - Do **NOT** add **Workflows** — despite the name, that permission grants *write* access to the `.github/workflows/*.yml` files (editing the CI definitions), which the agent never does. `Actions: Read` is the correct one for reading run status.
   - **Contents (Read)** is what `git fetch` authenticates against, so `github_fast_forward` (sync step 0) needs it — and `github_pr_diff` too, since a PR diff returns file content. Without it both fail while the PR, issue, and run tools keep working fine. Verified against a live org: three different states all surface as `403` on the git endpoint — a PAT awaiting org approval, an approved PAT missing `Contents`, and (as `404 Repository not found`) a repo the token can't see at all. The status code won't tell you which, but **one probe will**: a pending token can only read *public* resources, so if the PR/issue tools return private data the token is already approved and `Contents` is the thing missing. `Contents: Read` grants no ability to push: that takes `Contents: Read and write`, which the agent never needs.
5. Generate, copy the `github_pat_…` value.
6. Ensure the secret store exists (§D.1) and add one line per owner in your editor, named for the owner:
   ```
   GITHUB_TOKEN_MY_ORG=github_pat_...
   GITHUB_TOKEN_MY_LOGIN=github_pat_...
   ```
   `GITHUB_TOKEN=` is optional: it covers any owner without a line of its own.

**No token, already signed in?** For an owner with no key and no `GITHUB_TOKEN`, the `gh`-based tools use the operator's own `gh auth login` instead (`github_fast_forward` skips that repo). The per-owner token stays the recommended setup for anyone reviewing code.

**Writes.** A token can never do more than its owner's role on the repo: opening and labelling issues needs at least Triage, and attaching files or editing a PR needs Write. Labels and milestones must exist before a tool can apply them (`gh issue create --label` fails on an unknown label), so point the operator at the repo's Labels and Milestones pages. Attachments take png, jpg, gif, webp, svg, mp4, mov or webm, up to 10 MB each, and need `gh` 2.99.0 or later (`gh --version`); text such as a log goes in the issue body.

**Codex, when the home runs it.** If `<HOME>/.codex/hooks.json` exists, run the `codex_setup` MCP tool after the grants. It turns each `Bash(…)` deny into a `forbidden` rule in `.codex/rules/agentlayer.rules`, so `gh` is blocked in a Codex session too; Codex has no per-tool allow list, so the tool grants need nothing there. Skip it in a home that never opted into Codex: a later Codex wiring reads the deny from the settings on its own.

**(3) Repo defaulting (no config needed).** When a `github_*` call omits `repo`, the agent derives `owner/repo` from the `origin` remote of `AGENT_CODE_PATH`, then the first `AGENT_GIT_REPOS` entry — the same codebase pair init writes. An explicit `owner/repo` argument always wins. So scope each owner's token to whatever those paths point at (plus any repo you'll name explicitly).

**(4) Summary:**

```
✅ GitHub pack activated.

Tool permissions granted:  github_pr_list, github_pr_view, github_pr_comments, github_pr_diff,
                           github_pr_checks, github_run_list, github_run_view, github_run_log,
                           github_issue_list, github_issue_view, github_sweep, github_fast_forward,
                           github_issue_create, github_issue_comment, github_issue_update, github_pr_update,
                           github_comment_update
Asks every time:           github_pr_create  (from init's permissions.ask)
Denied:                    Bash(gh), Bash(gh *)  (GitHub goes through the tools)
Secret lines to add:       GITHUB_TOKEN_<OWNER> per owner, e.g. GITHUB_TOKEN_MY_ORG  (add to .state/secrets/.env)
                           GITHUB_TOKEN  optional, for any owner without its own line
Default repo:              resolved from AGENT_CODE_PATH / AGENT_GIT_REPOS; override per-call with repo="owner/repo"

Mint one fine-grained PAT per owner: read-only PRs·Issues·Metadata·Actions·Contents (NOT Workflows; no Checks exists),
plus Read and write on Issues · Pull requests only for the writes you want,
An org that holds fine-grained tokens for approval: a classic token under that owner's key instead,
with repo, read:org, read:user and user:email, and an expiry date. It reaches every repo your account can.
add each to <HOME>/.state/secrets/.env — never paste one into chat. Relaunch Claude Code to load them.
Requires the `gh` CLI on PATH (`brew install gh`).
```

### A.2e — API pack walk

The lightest pack: no API keys, no MCP tools, no permission grants. The `api-collections` skill authors request files the operator fires themselves; this walk picks which adapter(s) to set up.

**(1) Pick adapter(s).** `AskUserQuestion` (multi-select):

> **How do you want to fire drafted API requests?**
>
> - ☐ Bruno **(recommended)** — visual client: open the collection once, click Send, watch tests pass/fail
> - ☐ Postman — for teams already on it: requests land in the desktop app's Local View (Postman v12+)
> - ☐ curl — zero-install: requests come as terminal-runnable scripts

**(2) Bruno picked →** check the install — macOS: `ls /Applications | grep -i Bruno || which bru` · Windows (pwsh): `where.exe bru` or `Test-Path` on `$env:ProgramFiles\Bruno\Bruno.exe` / `$env:LOCALAPPDATA\Programs\bruno\Bruno.exe` · Linux: `which bruno || which bru`. If missing, offer to walk the install: macOS `brew install --cask bruno` · Windows `winget install -e --id Bruno.Bruno` (or `choco install bruno` / `scoop install bruno`) · [usebruno.com/downloads](https://www.usebruno.com/downloads). Then scaffold `<HOME>/reports/api/bruno/` if it doesn't exist (per `skills/api-collections/adapters/bruno.md`: `opencollection.yml` + `environments/default.yml` + `.env.example`) and tell the user to **Open Collection** in Bruno once, pointing at that folder.

**(3) Postman picked →** check the install — macOS: `ls /Applications | grep -i Postman` (version: `defaults read /Applications/Postman.app/Contents/Info.plist CFBundleShortVersionString`, needs 12+) · Windows (pwsh): `Test-Path "$env:LOCALAPPDATA\Postman\Postman.exe"` · Linux: `which postman`. If missing or below 12, offer the install or update: macOS `brew install --cask postman` · Windows `winget install -e --id Postman.Postman` · [postman.com/downloads](https://www.postman.com/downloads/). Then scaffold `<HOME>/reports/api/postman/` if it doesn't exist (per `skills/api-collections/adapters/postman.md`: `postman/collections/` + `postman/environments/Local.environment.yaml`) and tell the user to open it once in Postman: **Files → Open folder** in a workspace of its own, then stay in Local View.

**(4) curl picked →** nothing to install (curl ships with macOS, Linux, and Windows 10+). Confirm the default root `<HOME>/reports/api/curl/` — scripts arrive per platform (`requests.sh` for bash, `requests.ps1` using `curl.exe` for PowerShell) with run commands included. This adapter is also the automatic fallback whenever no client is detected, so picking nothing still leaves the skill working.

**(5) Summary** (reflect what was picked):

```
✅ API pack ready.

Adapters:            Bruno (installed | install offered) · Postman (installed | install offered) · curl (always available)
Default collections: <HOME>/reports/api/bruno/  (open once in Bruno: Open Collection → this folder)
                     <HOME>/reports/api/postman/  (open once in Postman: Files → Open folder → this folder)
                     <HOME>/reports/api/curl/   (terminal-runnable scripts)
Permissions granted: none needed — authoring writes files only; the agent never sends requests
```

### A.2f — Xcode pack walk

**macOS with Xcode 27 or later.** Gives the agent the ability to build, test, run, screenshot and debug Apple apps and Swift packages through **Apple's own Xcode MCP server**, running headless so no Xcode window is needed. Earlier Xcode versions ship only a bridge into a live Xcode process; the pack does not support them. Unlike the other packs this one is not about an API key: it is about reaching a toolchain the shell sandbox blocks. No credential is involved, so nothing here touches `.state/secrets/.env`.

**Why an MCP server and not the shell.** The Claude Code seatbelt blocks `xcrun`'s cache in `/var/folders`, CoreSimulator's XPC connection, and SwiftPM's nested sandbox, so `xcodebuild`, `swift build`, `swift test` and `simctl` all fail inside it. MCP servers run outside that sandbox. Codex's Seatbelt fails identically ([openai/codex#4987](https://github.com/openai/codex/issues/4987)), which makes "Apple tooling goes through MCP, never the shell" an architectural rule rather than a Claude Code workaround. Same principle as `setup_worktree` and the `github_*` family.

**(1) Preflight.** Probe before writing anything — an unusable pack that configures cleanly and then throws is the failure mode this avoids:

```bash
[ "$(uname -s)" = "Darwin" ] || echo "NOT_MACOS"
XCODE_LINE=$(xcodebuild -version 2>/dev/null | head -1)      # e.g. "Xcode 27.0"
[ -n "$XCODE_LINE" ] || echo "NO_XCODEBUILD"
XCODE_VERSION="${XCODE_LINE#Xcode }"                          # e.g. "27.0" — what .xcode-version holds
echo "XCODE_VERSION=$XCODE_VERSION"                             # printed on purpose: step 8 reads it from this output
xcrun -f mcp-server >/dev/null 2>&1 || echo "NEEDS_XCODE_27"    # the headless server only ships in 27+
```

(Test the captured string, not the pipeline: `xcodebuild … | head -1 || echo` would test `head`, which exits 0 on empty input, so the probe could never fire. A Command Line Tools-only Mac fails `xcodebuild -version` too, so no separate `xcode-select` probe is needed.)

- `NOT_MACOS` → stop. Say the pack is macOS-only (there is no Apple toolchain on Linux, WSL2 or Windows) and return to Step 1.
- `NO_XCODEBUILD` → stop. Full Xcode is required (the Command Line Tools alone do not ship the MCP binaries). Point at the Mac App Store or [developer.apple.com/xcode](https://developer.apple.com/xcode/).
- `NEEDS_XCODE_27` → stop. Report the version found and say the pack needs Xcode 27 or later; there is no degraded mode.

**(2) Register the server** in `$MCP_FILE` (`<HOME>/.mcp.json`, not `.claude/mcp.json`). Merge into any existing `mcpServers` object without clobbering; create `{"mcpServers": {}}` if the file is absent:

```json
"xcode": {
  "command": "xcrun",
  "args": ["mcpbridge"]
}
```

`mcpbridge` is the stdio transport; it routes to the headless `mcp-server` once that is enabled in step 6. There is no separate registration for headless.

Then parse-check the result — a silent parser fakes green:

```bash
bun -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); console.log("OK")' "$MCP_FILE"
```

**(3) Grant the MCP tool permissions** via §E, using the plain `mcp__xcode__<tool>` form (a server registered in `<HOME>/.mcp.json` gets no plugin namespace prefix).

Three entries, not a tool-by-tool list:

```jsonc
// permissions.allow
"mcp__xcode__*"
"mcp__xcode__DocumentationSearch"

// permissions.ask
"mcp__xcode__InvokeDebuggerCommand"
```

**Why a glob is correct here**, against this plugin's usual read-only-by-default instinct:

- **The syntax supports it.** Allow rules accept a tool-name glob after a literal `mcp__<server>__` prefix, with the server segment glob-free. `mcp__xcode__*` matches every tool from the `xcode` server. (An unanchored glob like `"*"` or `"mcp__*"` is skipped with a warning in an allow list, and a `mcp__` rule containing parentheses is skipped entirely, so no parameter-scoped form is available.)
- **Gating the project-surgery tools would buy nothing and cost something real.** `XcodeWrite`, `XcodeRM`, `XcodeNewTarget`, `UpdateTargetBuildSetting`, `AddEntitlement` and the rest only reach files the agent can already read and write with `Edit`/`Write`, because the code root is in `additionalDirectories` and the sandbox write grant. Prompting on them removes no capability. It does something worse: it makes the *safe* path (a structured tool call that keeps the pbxproj consistent) prompt while the *dangerous* path (hand-editing a several-hundred-KB pbxproj with `Edit`) stays silent, which is the exact inversion `xcode-project.md` tells the agent to avoid. A permission rule that pushes an agent toward the worse tool is worse than no rule.
- **It does not drift.** Apple ships tools with each Xcode release. An enumerated list silently goes stale: new routine tools start prompting, and the operator has no signal why.

**The one exception is the tool that adds capability the agent does not otherwise have.** `InvokeDebuggerCommand` drives LLDB, which can attach to a running process, read and write its memory, and run shell commands and Python directly (`platform shell`, `script`), outside the Bash seatbelt with nothing written to the repo. It is rare in the build-test-run loop, so the prompt costs little. An `ask` rule prompts even when a broader allow rule also matches (precedence is deny → ask → allow, and specificity does not reorder it), so it holds against the glob.

`RunCodeSnippet` stays under the glob by the same argument as the project-surgery tools. It runs model-written Swift outside the seatbelt, but so do `RunSomeTests` and `RunProject` on Swift the agent can already write into the code root. Gating it removes no capability, and it is the tool for checking a value while debugging logic, so a prompt there fires often and pushes the agent toward throwaway test files in the repo.

The bare server form `mcp__xcode` grants exactly the same set and behaves identically against the `ask` rule. Prefer the glob purely for legibility: it shares a namespace shape with the `ask` entries beside it, so a reader scanning `permissions.allow` sees at a glance that the pack's rules are all about one server.

`DocumentationSearch` is also named on its own. It only reads Apple's documentation, and it is the call an agent makes most while planning, so it keeps its grant if the operator narrows the glob.

**(4) Grant the Bash patterns** via §E. Add to `permissions.allow`:

- `Bash(xcodebuild *)`
- `Bash(xcrun simctl *)`
- `Bash(xcrun xctrace *)` — Instruments from the command line, for Apple's `xctrace` skill (profiling, hangs, memory).
- `Bash(xcrun mcp-server status)`

And to `permissions.ask`, so each one waits for the operator:

- `Bash(xcrun simctl delete *)` · `Bash(xcrun simctl erase *)` · `Bash(xcrun simctl runtime delete *)` — destroy simulator state, its installed apps, or a whole runtime with every device on it. The runtime rule is its own entry because `xcrun simctl delete *` does not match a command whose next word is `runtime`, while the `xcrun simctl *` allow does.
- `Bash(xcodebuild *-exportArchive*)` · `Bash(xcrun altool *)` · `Bash(xcrun notarytool *)` — these are the upload path. **An App Store or TestFlight submission can never happen without the operator's tap**, which is the whole point of the pair: `xcodebuild archive` is routine, everything that leaves the machine is gated.

`ask` rules are evaluated before `allow` rules (specificity does not reorder them), which is what makes the `xcodebuild *` allow safe to pair with the `-exportArchive` ask.

**(5) The sandbox exclusion — an operator step, by necessity.**

`permissions.allow` only silences the confirm prompt; it does not take a command out of the OS sandbox. Without an exclusion, an allowed `xcodebuild` still dies on the seatbelt. The entry that fixes it:

```json
"sandbox": {
  "excludedCommands": ["xcrun simctl *", "xcodebuild *", "xcrun xctrace *"]
}
```

`simctl` needs it to reach CoreSimulatorService over XPC and write its log under `~/Library/Logs/CoreSimulator`; `xcodebuild` needs it for the keychain (distribution certificate) and DerivedData; `xctrace` needs it for Instruments' analysis cache under `/var/folders/…/C/com.apple.dt.InstrumentsCLI` (sandboxed, `xctrace version` answers but `xctrace list devices` and every recording abort with "Cannot create temporary directory for Instruments Analysis Core"). Nothing else leaves the sandbox — this is a per-command exclusion, not a sandbox disable.

**The agent does not write this line.** An agent widening its own sandbox reads as self-modification, and the auto-mode classifier refuses it (observed 2026-09-18, and correctly). So generate the paste-ready block and hand it over, following the `automode-block.ts` precedent — an operator instruction is a generated artifact, never a description:

1. Read `$PROJECT_SETTINGS`, `$SETTINGS_FILE` and the user-global `~/.claude/settings.json`. If none enables the sandbox, say so and stop here: the exclusion is unnecessary, and no file is written.
2. `excludedCommands` merges across layers, so union the three files' arrays and compute only the *missing* entries. If all three patterns are already present, skip the rest of this step and say so.
3. Write `<HOME>/.state/updates/xcode-sandbox.md` containing the exact JSON to merge, the file path to merge it into, and one line on what each pattern buys.
4. Quote that file verbatim in the summary (step 10). Do not paraphrase it.

**(6) Surface the one-time headless setup.** Sudo-gated, so it is the operator's to run. Print verbatim:

```sh
sudo xcrun mcp-server enable
sudo xcrun mcp-server allow-folder <CODE_ROOT> --always
xcrun mcp-server status            # prints the pending agent id on first connect
sudo xcrun mcp-server approve <id>
```

Use the resolved `AGENT_CODE_PATH` / `AGENT_GIT_REPOS` root for `<CODE_ROOT>`, and say that `allow-folder` can be repeated for each tree that holds Apple projects. Two notes worth stating once:

- **Apple approves each agent individually.** A home that also runs Codex queues a second id on that harness's first connect, cleared the same way. `xcrun mcp-server status` lists both.
- Until the chain completes, `/mcp` shows `xcode` failing and calls return "not approved" or a `-32001` timeout. That is the missing step, not a broken pack.

Then the export of **Apple's skills**, also the operator's, because it talks to a running Xcode over XPC, which the sandbox blocks. With Xcode open:

```sh
xcrun agent plugin path --plugin-format claude
```

It materializes Xcode's own agent plugin, `xcode-integration`, at `~/Library/Developer/Xcode/CodingAssistant/ExportedPlugins/<build>/claude/` and prints that path. The skills inside (SwiftUI, App Intents, app resizability, translation with per-language style guides, device interaction, `xctrace`, test modernization, accessibility audits, build-setting hardening) are written by Apple's framework teams, and the Xcode tools' own descriptions tell the agent to load them. `xcode.md` routes the agent to read them as files from that folder. **Do not load the folder as a plugin** (`--plugin-dir` or a directory marketplace): its `.mcp.json` registers a second `xcode` server under the plugin's namespace, which `mcp__xcode__*` does not cover, so every Xcode tool would exist twice and the copy would prompt. Don't use `xcrun mcpbridge run-agent claude` either: it launches Xcode's own copy of Claude Code with its own config directory, so the home's settings, plugins and launcher never load. The folder is per Xcode build, so each Xcode update needs this command run again; until then the agent finds no folder and says so.

**(7) Seed the coding rules.** Copy the pack's two rules into the home if absent, preservation-aware (the same shape as init's rule seeding):

```bash
mkdir -p "$HOME_DIR/.claude/rules"
for name in xcode xcode-project; do
  src="${CLAUDE_PLUGIN_ROOT}/templates/rules/$name.md"
  dest="$HOME_DIR/.claude/rules/$name.md"
  if [ -f "$dest" ]; then echo "KEPT: $dest"; else cp "$src" "$dest" && echo "SEEDED: $dest"; fi
done
```

Never overwrite an existing rule — the operator may have edited it. Report kept vs seeded.

`xcode.md` deliberately carries **no `paths:` frontmatter**, so it loads unconditionally every session. That is not an oversight: Claude Code's path-scoped rules "trigger when Claude reads files matching the pattern, not on every tool use", so a rule globbed on `**/*.swift` would never fire on "build the iOS scheme" — the exact moment the toolchain routing has to be in context. It holds only what must be in context before any file is read: the toolchain routing, headless recovery and the ground rules. `xcode-project.md` is path-scoped to project files and Swift sources, and carries project surgery plus the reference material (previews and the iPhone Duo, the oldest-OS launch check, what to do after an Xcode update, Apple's own skills); `xcode.md` ends by naming it, since code reached only through the Xcode tools may never trigger a path rule.

**(8) Offer the repo scaffold.** `AskUserQuestion`:

> **Scaffold an agent manual for an Apple repo?**
> Drops a fill-in `AGENTS.md` (targets, schemes, versioning, dependency policy, the agent build loop, verification ladder, pitfalls) plus the one-line `.claude/CLAUDE.md` bridge and a `.xcode-version` pin. You fill the placeholders.
>
> - Yes — an app repo (`.xcodeproj` / `.xcworkspace`)
> - Yes — a Swift package (`Package.swift`)
> - Skip — I'll write the manual myself

On yes, ask for the repo path. If it sits outside the code root init granted, say so before writing anything: the agent can only edit there once the tree is in `permissions.additionalDirectories` and `sandbox.filesystem.allowWrite` (the same pair init writes for the code root), and the headless server needs its own `allow-folder` for it (step 6). Then:

- Copy `${CLAUDE_PLUGIN_ROOT}/templates/repo/AGENTS-apple-app.md` (or `AGENTS-apple-package.md`) to `<repo>/AGENTS.md`. **If `<repo>/AGENTS.md` already exists, never overwrite it** — write the scaffold to `<repo>/AGENTS.apple-scaffold.md` instead and tell the operator to merge the sections they want.
- Write `<repo>/.claude/CLAUDE.md` containing exactly `@../AGENTS.md`, unless it exists. If the repo already has a root `CLAUDE.md`, skip the bridge and say so: Claude Code would load both, and which file carries the repo's instructions is the operator's call.
- Write `<repo>/.xcode-version` containing the `XCODE_VERSION` value the preflight printed (the bare number, `27.0`, not the `Xcode 27.0` line), unless it exists. Shell state does not survive between Bash calls, so take it from that output rather than re-expanding `$XCODE_VERSION`.
- Say plainly that the scaffold is placeholders: an unfilled manual is worse than no manual, and the agent will read it as fact.

**(9) Codex, when the home runs it.** Skip entirely if `<HOME>/.codex/hooks.json` is absent: a home that never opted into Codex is not wired here. It loses nothing by the skip, because the generator reads the pack's registration from `$MCP_FILE` on every run, so a later Codex wiring (init Step 7c, or `$upgrade` from a Codex session) carries `xcode` across on its own.

- Run the `codex_setup` MCP tool. Nothing is hand-merged: the generator at `skills/init/scripts/codex-setup.ts` mirrors the `xcode` entry of `$MCP_FILE` into an `[mcp_servers.xcode]` table it owns (regenerated each run, the operator's own keys inside it kept), turns the ask patterns into `prefix_rule` entries in `.codex/rules/agentlayer.rules`, and derives `[permissions.agentlayer.workspace_roots]` from Claude's `permissions.additionalDirectories`. A hand edit to any of those is overwritten on the next run, so do not write them. The report's `profile.servers` lists the pack servers mirrored; expect `["xcode"]`.

  **Five of the six carry over, not all six.** The generator turns `Bash(<words> *)` into a prefix rule by stripping the trailing ` *` and then dropping anything that still contains a glob character (`askPrefixes` in `skills/init/scripts/codex-setup.ts`). So `xcrun simctl delete`, `xcrun simctl erase`, `xcrun simctl runtime delete`, `xcrun altool` and `xcrun notarytool` all become rules, but **`Bash(xcodebuild *-exportArchive*)` does not**: its wildcard is mid-pattern, and a Codex prefix rule matches leading argv words, which a flag in an arbitrary position is not. State this plainly in the summary rather than implying parity. In practice the gap is moot today: Codex's Seatbelt blocks `xcodebuild` outright ([openai/codex#4987](https://github.com/openai/codex/issues/4987)) and no per-command exclusion is wired on that host, so an export cannot run from Codex at all, and `altool`/`notarytool` are gated regardless. If Codex ever gains an exclusion, the export rule belongs in a *separate* `.rules` file in that directory (Codex loads every one), since the generated file is overwritten on each run.
- Note that Codex's non-interactive `codex exec` auto-cancels MCP calls, so headless Codex builds are not there yet; interactive `codex` sessions are fine.

**(10) Summary:**

```
✅ Xcode pack activated (macOS, Xcode <version>, headless).

MCP server registered:     xcode → xcrun mcpbridge  (in <HOME>/.mcp.json)
Tool permissions granted:  mcp__xcode__*  (the whole server), mcp__xcode__DocumentationSearch
Gated (ask):               InvokeDebuggerCommand  ← LLDB can shell out, outside the sandbox
Bash allowed:              xcodebuild *, xcrun simctl *, xcrun xctrace *, xcrun mcp-server status
Bash gated (ask):          simctl delete/erase/runtime delete, -exportArchive, altool, notarytool  ← uploads need your tap
Rules seeded:              .claude/rules/xcode.md (always on), xcode-project.md (path-scoped)
Repo scaffold:             <path written, or "skipped">
Codex:                     <codex_setup re-run: [mcp_servers.xcode] mirrored from .mcp.json, 5 of 6 ask
                           rules carry over (-exportArchive has no prefix-rule form), or "not wired here;
                           picked up when Codex is">

⚠️ Three steps are yours — I can't do any of them:

1. Sandbox exclusion (I'm not allowed to widen my own sandbox). Merge into
   <HOME>/.claude/settings.json — the exact block is in <HOME>/.state/updates/xcode-sandbox.md:

   "sandbox": { "excludedCommands": ["xcrun simctl *", "xcodebuild *", "xcrun xctrace *"] }

2. Headless enablement (sudo):
   sudo xcrun mcp-server enable
   sudo xcrun mcp-server allow-folder <CODE_ROOT> --always
   xcrun mcp-server status          # note the pending agent id
   sudo xcrun mcp-server approve <id>

3. Apple's skills, with Xcode open (again after every Xcode update):
   xcrun agent plugin path --plugin-format claude

Then relaunch Claude Code and check /mcp — `xcode` should be connected.
```

---

### A.2g — Helpdesk pack walk

Gives the agent a support helpdesk through one tool surface, whichever helpdesk it is: `helpdesk_connections` lists the configured helpdesks, `helpdesk_tickets` lists tickets updated in a window, `helpdesk_ticket` reads one ticket's whole conversation, `helpdesk_attachment` downloads a log or screenshot from it into a temp folder, `helpdesk_accounts` and `helpdesk_lookups` list accounts and reference data (statuses, categories, tags, teammates, macros), `helpdesk_stats` counts the open tickets updated in a window (numbers only, the read sync runs), `helpdesk_note` adds a **private note** that agents see and the customer never does, and `helpdesk_assign` assigns a ticket to a teammate (SupportCandy). Those are the pack's two writes, there so the agent can leave a draft reply or a finding and hand the ticket to the person who sends it. No tool replies to a customer, changes a ticket's status or closes it. Tickets come back with the people on them (the customer, the assignee, each message's author) so the agent can find the account and answer by name. Two connectors ship: **SupportCandy** (the WordPress helpdesk plugin) and **Pylon**.

**(1) Pick the helpdesk(s)** (`AskUserQuestion`, multi-select): SupportCandy · Pylon. With both configured, each call names the one it means.

**(1b) Which project is it for?** One connection is one SupportCandy site or one Pylon workspace, and it usually serves one project's support. For each helpdesk picked in (1), ask (`AskUserQuestion`) which project this connection is for. Offer up to three of the home's projects (`projects/*/README.md`; prefer ones whose README mentions support, a helpdesk or the app, then the most recently updated), plus **No project**; "Other" takes any other project's slug. When the helpdesk skill's setup handed off for a project, that project is the answer: don't ask again.

- **A project** names the connection after its slug, and every key it uses carries that name as a suffix, uppercased with anything but letters and digits as `_` (project `acme-shop` → `SUPPORTCANDY_URL_ACME_SHOP`, `PYLON_API_TOKEN_ACME_SHOP`). Its queue profile gets `connection: <slug>` (step 6), so that project's tickets always come from that site. If the project shares a site or workspace already set up for another project, say which connection to reuse instead, and no new keys are written.
- **No project** is the **default** connection, on the plain keys below (`SUPPORTCANDY_URL`, `PYLON_API_TOKEN`). Calls and profiles that name no connection use it.

A named connection reads only its own keys and never borrows the default's, since those reach a different site. Then ask whether another project needs a connection, and repeat until the operator says no. Re-running this walk adds more and never overwrites a line that exists.

**(2) Pick the level** (`AskUserQuestion`):

> **What may the agent do in the helpdesk?**
> - Read tickets, leave draft notes and assign tickets (Recommended) — grants every helpdesk tool
> - Read only — grants `helpdesk_connections`, `helpdesk_tickets`, `helpdesk_ticket`, `helpdesk_attachment`, `helpdesk_accounts`, `helpdesk_lookups` and `helpdesk_stats`; no notes

**(3) SupportCandy** — surface these steps verbatim; they happen on the WordPress site, as an admin:

1. **Turn the REST API on:** SupportCandy → Settings → Advanced → REST API. While it's off the plugin registers no REST routes at all, so every call returns 404.
2. **Make an agent role for the assistant:** SupportCandy → Agent Roles → add a role (e.g. "Assistant") that can **view tickets** and **view and add private notes**, and nothing else: no reply, no status or category changes, no delete. The plugin checks reply and private-note rights separately, so this role can leave notes but can't answer a customer, whatever is asked of it. For the agent to assign tickets as well, also tick **Assign Agents** for the assignment states it should hand off (unassigned, and assigned to me).
3. **Make a dedicated WordPress user** (Users → Add New, e.g. `support-assistant`) with the lowest WordPress role the site allows, then add it under SupportCandy → Agents with the role from step 2. Never reuse a person's login: every note it writes is attributed to this user.
4. **Keep the API out of the page cache.** A caching plugin can save the answer to the assistant's API reads and hand it to anyone who asks for the same address, login or not, since the application password travels in a header rather than a cookie. Reads then go stale, and the ticket list is readable without a login. In LiteSpeed Cache, turn off **Cache → Cache REST API**, or add `/wp-json/supportcandy/` to **Excludes → Do Not Cache URIs**; then purge the cache. Other caching plugins have an equivalent exclude.
5. **Create its application password:** Users → that user → Application Passwords → name it after this agent → Add, and copy the password. WordPress only offers this on an HTTPS site.
6. For each connection, ask for the site address and the username (`AskUserQuestion`; neither is a secret) and write them with §D.2: `SUPPORTCANDY_URL` (the site root, e.g. `https://help.acme.test`) and `SUPPORTCANDY_USERNAME`, or `SUPPORTCANDY_URL_<NAME>` and `SUPPORTCANDY_USERNAME_<NAME>` for a named one. Steps 1–5 happen on each site.
7. Ensure the secret store exists (§D.1) and have the operator add one password line per connection, in their editor:
   ```
   SUPPORTCANDY_APP_PASSWORD=xxxx xxxx xxxx xxxx xxxx xxxx
   SUPPORTCANDY_APP_PASSWORD_<NAME>=xxxx xxxx xxxx xxxx xxxx xxxx
   ```

**(4) Pylon** — a Pylon admin mints an API token under Settings → API. The token reads the whole workspace, and notes are posted as the token's user. Ensure the secret store (§D.1) and have the operator add `PYLON_API_TOKEN=…` in their editor, plus `PYLON_API_TOKEN_<NAME>=…` for each named workspace.

**(5) Grant** via §E: `mcp__plugin_agentlayer_agent__helpdesk_connections`, `mcp__plugin_agentlayer_agent__helpdesk_tickets`, `mcp__plugin_agentlayer_agent__helpdesk_ticket`, `mcp__plugin_agentlayer_agent__helpdesk_attachment`, `mcp__plugin_agentlayer_agent__helpdesk_accounts`, `mcp__plugin_agentlayer_agent__helpdesk_lookups`, `mcp__plugin_agentlayer_agent__helpdesk_stats`, and, at the recommended level, `mcp__plugin_agentlayer_agent__helpdesk_note` and `mcp__plugin_agentlayer_agent__helpdesk_assign`.

**(6) Offer each project its queue profile** (`AskUserQuestion`, one question per project from 1b that has no `projects/<slug>/helpdesk.md` yet): "Set up <slug>'s support queue now?" A profile is the queue's own workflow: its connection, which statuses count as open, what the pulse does and how often, the bug lifecycle, replies, context and any routines of its own. The helpdesk skill's setup interview writes it, with `connection: <slug>` already filled in, and tunes it later. A yes is done after the relaunch, since the interview lists the helpdesk's connections and statuses: carry `/agentlayer:helpdesk setup <slug>` into the summary for each. A **No project** connection gets no profile here; any project can use it later through setup by leaving `connection` out.

**(7) Summary:**

```
✅ Helpdesk pack activated.

Helpdesks:              <SupportCandy / Pylon>
Connections:            <no project (default) / <slug> for each project, …>
Tool permissions:       helpdesk_connections, helpdesk_tickets, helpdesk_ticket, helpdesk_attachment, helpdesk_accounts, helpdesk_lookups, helpdesk_stats[, helpdesk_note, helpdesk_assign]
Settings env:           SUPPORTCANDY_URL[_<NAME>], SUPPORTCANDY_USERNAME[_<NAME>]   (SupportCandy)
Secret lines to add:    SUPPORTCANDY_APP_PASSWORD[_<NAME>] and/or PYLON_API_TOKEN[_<NAME>]  (in .state/secrets/.env)

Relaunch to load the secrets, then check with: "list helpdesk tickets from the last day".
Then: /agentlayer:helpdesk setup <slug> for each project's queue, and /agentlayer:helpdesk pulse <slug> once it's written.
A 404 means the REST API is off; a 401 means the password, the username, or the user isn't a SupportCandy agent.
```

### A.2h — App Store pack walk

Gives the agent `appstore_reviews`: any app's App Store reviews by its link or id, newest first, with rating counts, the app version and the storefront. It reads Apple's public review feed, so there is no key and no Apple account involved, and it never replies to a review. Reviews are kept per country storefront; the tool picks storefronts itself, starting with every one and learning where an app's reviews come from (`.state/appstore/<id>.json`). Apple's feed keeps about the 500 most recent reviews per storefront and now and then comes back blank: the tool says what it read, and a read where nothing came back gives no count rather than zero.

**(1) Grant** via §E: `mcp__plugin_agentlayer_agent__appstore_reviews`.

**(2) Summary:**

```
✅ App Store pack activated.

Tool permission:   appstore_reviews
Keys:              none

Check with: "show the latest App Store reviews for <app link>".
To watch an app's reviews in a helpdesk pulse, add `appstore: <id>` to its queue profile (/agentlayer:helpdesk setup <slug>).
```

### A.2i — Slack pack walk

Gives the agent read-only Slack through the `slack_*` MCP tools: the `slack` skill's pulses, the attention queue's `Replies I owe` and `External threads waiting`, and sync's `🔔 Slack` block. Each operator authorizes their own Slack account with a **user token via PKCE OAuth**: The agent sees only the channels that account can see. No bot, no DM scope, no write scope. Reads run in the unsandboxed MCP server, which can read the deny-gated token file; only the one-time `auth` runs in a terminal.

**(0) Find the Slack app's Client ID.** Read `AGENT_SLACK_CLIENT_ID` from `$SETTINGS_FILE` `env` (only that key). If it's set and not empty, a teammate or an earlier run already created the app: skip to (1). Otherwise ask with `AskUserQuestion`: **"Does your Slack workspace already have an app for the agent?"**, with the options *Yes, I have its Client ID* / *No, walk me through creating one* / *Skip Slack for now*.

For *No*, hand over these steps verbatim. They're done once per workspace, by anyone allowed to create apps there:

> 1. Open <https://api.slack.com/apps> → **Create New App** → **From scratch**. Name it after your agent and pick your workspace.
> 2. **OAuth & Permissions** → **User Token Scopes** (not Bot Token Scopes): add `channels:history`, `channels:read`, `groups:history`, `groups:read`, `users:read` and `search:read`. Nothing else: The agent refuses a token with any write or DM scope.
> 3. **OAuth & Permissions** → **Redirect URLs**: add `http://localhost`.
> 4. **OAuth & Permissions** → **Advanced token security via PKCE**: turn it **on**. Slack says this can't be undone, and it's what lets the agent sign in without a client secret.
> 5. **Basic Information** → copy the **Client ID** (it's public, not a secret) and paste it here.
> 6. If your workspace requires admin approval, **Install to Workspace** and have an admin approve it once. Teammates don't need to repeat any of this.

With a Client ID in hand (pasted, or from *Yes*), plant it in `$SETTINGS_FILE` `env` as `AGENT_SLACK_CLIENT_ID` with §D.2 **Set value**. *Skip* ends the walk with nothing granted.

**(1) Grant** via §E: the seven read tools `mcp__plugin_agentlayer_agent__slack_whoami`, `..._slack_channels`, `..._slack_history`, `..._slack_batch_history`, `..._slack_thread`, `..._slack_search` and `..._slack_waiting`; `WebFetch(domain:slack.com)` (follows a pasted permalink, which without Slack cookies only ever reaches public pages); and `Skill(agentlayer:slack)`, so the skill runs on "slack pulse" without a confirm prompt.

**(2) Auth, from a terminal outside the agent.** The OAuth callback binds a localhost port, which the sandbox blocks, so the operator runs it. Resolve the CLI path first (under Codex, `CLAUDE_PLUGIN_ROOT` is the plugin root the session context names):

```bash
AGENT_CLI="${CLAUDE_PLUGIN_ROOT}/src/cli.ts"
test -f "$AGENT_CLI" || echo "AGENT_CLI_MISSING: $AGENT_CLI"
```

Then hand over, with both paths filled in:

> **One-time Slack sign-in, in your own terminal (about 30 seconds)**
>
> 1. Open a new terminal window, not this session.
> 2. Paste: `cd <HOME_DIR> && bun <AGENT_CLI> slack auth`
> 3. Your browser opens Slack's authorize page. Click **Allow**, then close the tab once it says you're signed in.
> 4. The terminal prints `{"ok": true, ...}`. Come back and say **done** (or paste the error).

Wait for the answer. On an error, explain it (common: `AGENT_SLACK_CLIENT_ID` not loaded yet, which a relaunch fixes; PKCE left off; the app awaiting admin approval) and stop the walk. Tokens land in `<HOME>/.state/secrets/slack/slack-tokens.json` (mode `0600`).

**(3) Verify** with `slack_whoami` (a relaunch may be needed first for the new grants and env key to load). It returns `connected: true` with the Slack identity and the granted scopes; `connected: false` means the sign-in didn't land, so ask for the terminal's output.

**(4) Bootstrap the channel map** `<HOME>/knowledge/concepts/slack-channels.md`, only if it doesn't exist: run the `slack` skill's first-run bootstrap (`slack_channels`, the three-tier classification, sections `Team`, `External`, `Reference (opt-in)`, `Uncategorized`). An existing file is the operator's: leave it and say so. Sections that come out empty stay in the file.

**(5) Summary:**

```
✅ Slack pack activated.

Client ID:          AGENT_SLACK_CLIENT_ID in settings.local.json (public, not a secret)
Tool permissions:   slack_whoami, slack_channels, slack_history, slack_batch_history, slack_thread, slack_search, slack_waiting · WebFetch(domain:slack.com) · Skill(agentlayer:slack)
Signed in:          <@user in workspace | deferred | failed: <error>>
Tokens:             <HOME>/.state/secrets/slack/slack-tokens.json (0600)
Channel map:        <HOME>/knowledge/concepts/slack-channels.md (<bootstrapped, N channels | already there, left alone>)

Try: "slack pulse". The attention queue and sync now show the replies you owe, external threads waiting an hour or more, and channels you join that the map doesn't list yet.
Refresh tokens expire after 30 days unused; re-run `bun <AGENT_CLI> slack auth` then.
```

---

### A.2j — cmux pack walk

Gives a cmux user the AgentLayer sidebar: one native panel in cmux's right sidebar for every agent home on the Mac that joins it, under the cmux Manager's header and tallies, with four tabs, each for the agent of the workspace you're in. **Sessions** lists every agent session, sorted by what needs you (cmux Manager), with the agent's proposals and notes in INBOX above them; it is where the sidebar opens, and its search row carries the agent's dashboard, roadmap and Finder buttons. **Projects**: a search over its tasks; a Tasks card with every live task counted, what's overdue or due this week, and the agenda by due date with each task badged with its project; then its projects grouped at work, blocked and quiet, each card with its counts, progress in the project's colour and next task, opening into its roadmap, pins and tasks. A switch beside its search shows the **Goals** instead: the year's theme, then today, this week, this month and this year, each goal with its headline, what counts as done and the block's notes, read from the goal blocks in TASKS.md. **Reports**: a search; its pins, then its newest reports by day, each card badged with its kind. **Recent**: the home's newest changed files by day, with a search. A task or report opens as a full tab, formatted. There are no MCP tools, keys or permissions: the plugin's CLI writes `~/.config/cmux/sidebars/agentlayer.js`, and every dashboard refresh (which every task change triggers) puts this home's latest projects, tasks, pins and reports in it, writing only when something changed. cmux redraws within a second and returns to Sessions. **macOS with cmux 0.65.2 or later.**

**(1) Check cmux:** `test -d /Applications/cmux.app && echo CMUX || echo NO_CMUX`. On `NO_CMUX`, stop: the sidebar needs the cmux app, from https://cmux.com.

**(2) Recommended settings.** cmux draws with Ghostty's engine and reads its settings. Check both files against the recommended ones the plugin ships (`install/templates/`); the check only reads:

```bash
bun "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" cmux settings --file=ghostty
bun "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" cmux settings --file=cmux
```

In a session started with `agent` (this agent has its own Claude subscription), the cmux check recommends `agent` for the Claude Code button; pass `--launcher=claude` or `--launcher=agent` to choose. Add `--host=` with each of Codex and Antigravity that `packs_status` reports `ready` (comma-separated, `--host=codex,antigravity`), so their buttons are recommended too. Each prints how many recommended settings are already set, what's missing, and what the operator set differently (theirs are kept, never flagged as wrong). When something is missing it also prints the command to run and, under **To paste**, the text to copy. Show the operator both, in that order: they copy the text, then run the command themselves in a terminal. Don't write either file. For cmux's JSON the command backs the file up and opens it in CotEditor, where they merge the fragment by hand. Exit 0 means nothing is missing, so say so in one line and move on.

**(3) Install.** The sandbox can't write `~/.config/cmux/`, and cmux's CLI only answers from a terminal inside cmux, so hand the operator this line to run in a cmux terminal:

```
bun "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" cmux sidebar install --home="<HOME_DIR>"
```

It checks the cmux version, adds this home to the sidebar (starting the file if this is the first home), has cmux validate it under a staging name so a rejected file never replaces the installed one, and selects it in the right sidebar. It ends with "<name> is in the AgentLayer sidebar." "cmux didn't accept the sidebar" almost always means it ran in a terminal outside cmux. Every other agent home on the Mac joins with the same line, run with its own `--home`.

**(4) Summary:**

```
✅ cmux pack activated.

Sidebar:           ~/.config/cmux/sidebars/agentlayer.js (this home joined)
Tool permissions:  none
Keys:              none

Show it:           cmux right-sidebar set custom agentlayer
Refresh by hand:   bun "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" cmux sidebar refresh --home="<HOME_DIR>"
```

### A.2k — Notes walk

Turns on the heartbeat's scouting: after each brain refresh it sends at most three short notes a day, each a finding it checked with one next step. A home lens (the brain against itself, what waits on the operator) reads the home and reaches no web. A web lens runs in a separate scout that sees only `knowledge/public.md`: the operator's list of what may go into a web search. Scouting stays off until the operator approves that list, so this walk writes it first and turns scouting on last. No keys, no permissions.

**(1) Read what's there.** If `<HOME>/knowledge/public.md` exists, show it as it is and ask whether to keep it or redraft it; keeping it goes to (4).

**(2) Draft it from the home.** Read the project READMEs (`projects/*/README.md`), the user profile (`knowledge/user/profile.md`, its `## Signal Topics` and location) and the manual's confidentiality rules (`AGENTS.md`, `SOUL.md`). Write bullets under five headings, nothing else:

- `## Names`: companies, products and apps that have a public website.
- `## Sites`: those websites, each one plain `https://` link with no query (the READMEs' **Website:** and domain lines; the operator's public profile or portfolio site when they keep one), and each product's source of truth: its store listing, its changelog or releases page. The scout reads what is current there, so nobody updates this list on a release.
- `## Facts`: at most five short public facts that stay true across releases (what a product is, where it runs). Never a version number (the code refuses one), a plan, a date not yet reached, or a former name.
- `## Topics`: the signal topics, each one short line.
- `## Place`: the city and country.

Leave out everything that isn't already public: people's names (family, colleagues, clients), customers, an employer or client the manual keeps confidential and any topic about one, emails, phone numbers, registration and ID numbers, addresses, amounts and prices, internal ids, private repositories, and anything not yet released. When unsure, leave it out and say so. Show the draft as a fenced block with a line per item left out and why.

**(3) The operator approves it.** `AskUserQuestion`: **Write this list?** — Write it / Change it / Cancel. On Change, take their edits and show the result again. Nothing is written before a Write. Then write `<HOME>/knowledge/public.md` with `title`, `created` and `updated` frontmatter, a one-line note that every bullet may go into a web search and that the compile never writes the file, and the five headings. Add it to `knowledge/index.md` under `## User` if it isn't there.

**(4) Check what the code keeps.**

```bash
bun "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" notes public
```

It prints how many bullets the code keeps under each heading, then a "Left out" line for each bullet it refuses: an email address, a long number, a secret, a version number in a fact, or a link that isn't plain https. Relay any, and fix them with the operator before going on. It hands out no scouting run, so checking spends no lens's turn.

**(5) Turn scouting on.** Set `AGENT_NOTES_SCOUT` to `true` in `$SETTINGS_FILE`'s `env` (§D.2). The heartbeat reads it at its next tick; no restart. Turned on with no `public.md`, scouting runs the home lenses only.

**(6) Summary:**

```
✅ Notes activated.

Public brief:  knowledge/public.md (N names, N sites, N facts, N topics)
Scouting:      AGENT_NOTES_SCOUT=true in .claude/settings.local.json
Runs:          after each brain refresh in the heartbeat (/heartbeat), at most 3 notes a day
Try it now:    /heartbeat scout, in the heartbeat's tab
```

### A.2l — Finances walk

Sets up the finances project: a profile per company and for the operator, their tax obligations and accounts, and the categorising rules. No keys or permissions; the `finances` skill is granted at init.

**(1) Exchange rates.** The page's summaries switch between each entity's currency and USD at monthly central-bank reference rates from Frankfurter (no key; only currency codes and dates are sent). Add `api.frankfurter.dev` to `sandbox.network.allowedDomains` in `$PROJECT_SETTINGS` when it's missing (union, never replace), before anything renders the page. A refusal or an offline machine only means the USD view leaves lines out until the next render.

**(2) Profiles.** Open `${CLAUDE_PLUGIN_ROOT}/skills/finances/references/playbooks/tax/setup.md` and follow it from its first step. It creates `$PROJECTS/finances/` with an `entities/<slug>.md` per entity and runs the calendar. For a half-done pack, `packs_status` names what's left ("acme's bank accounts"): do only that part of the playbook.

**(3) Categorising rules.** When `projects/finances/RULES.md` is absent, run `bun "${CLAUDE_PLUGIN_ROOT}/skills/finances/scripts/rules.ts" init` and tell the operator the file is where their plain-language rules go ("Grab rides are transport").

**(4) Summary:**

```
✅ Finances set up.

Profiles:   projects/finances/entities/ (N companies, personal)
Calendar:   N deadlines filed as tasks
Rules:      projects/finances/RULES.md
Next:       drop statements into projects/finances/data/inbox/ and say "import my statements"
```

Finances can't be removed here: the project holds the operator's books and statements. Say so if asked, and point at archiving the project instead.

### A.2m — Codex walk

Runs this agent in OpenAI's Codex from this home as well. Open `${CLAUDE_PLUGIN_ROOT}/skills/init/SKILL.md`, go to Step 7c, and follow it from "Generate them with the `codex_setup` MCP tool" to the end of the step, without its opening question: picking this row was the yes. Then show the operator three things: the `codex_setup` report, the user-level note verbatim, and the trust step (trust the folder, then trust the four hooks under `/hooks` in their first Codex session here). On a set-up row, re-running the walk regenerates the same files, keeping the operator's own values. Removal isn't offered: the wiring is the home's `.codex/` folder, which the operator can delete themselves.

### A.2n — Antigravity walk

Runs this agent in Google's Antigravity from this home as well. Open `${CLAUDE_PLUGIN_ROOT}/skills/init/SKILL.md`, go to Step 7d, and follow it from "Antigravity loads this plugin as a plugin of its own" to the end of the step, without its opening question: picking this row was the yes. Quote the generated note verbatim, along with the step's three facts. The pack reads as set up once `~/.gemini/config/plugins.json` names this plugin's checkout, which happens when the operator pastes the note. That entry is the operator's whole machine, not just this home, so after the paste every agent home on the checkout shows Antigravity as set up. Removal isn't offered, because the plugin never edits that file; to take Antigravity out, the operator deletes the entry.

## Section B — Register an external remote MCP server

For third-party **remote** MCP servers (an `https://…` endpoint authenticated by a bearer token) that aren't part of a first-party pack — e.g. a log platform's hosted MCP. The entry lands in `$MCP_FILE`, the token in `$SECRETS_ENV`, always via the hardened wrapper below. Never register a remote server bare or hand-roll a wrapper.

**Why the wrapper is hardened:** `mcp-remote` (the stdio↔remote bridge) treats a 401 as "start interactive OAuth" — it registers a client and opens an authorize URL in the operator's browser, and it has no flag to disable that. A wrapper that execs it with a silently-empty token turns a missing secrets file into a browser-tab storm: every session spawns the server, every restart opens a fresh tab. Four rules make that impossible:

1. **Fail fast on an empty credential.** Test the env var and `exit 1` with a loud stderr line *before* exec'ing the client. Worst case is a failed server in `/mcp`; interactive auth can never run.
2. **No `$PWD` fallback for the secrets path.** Sessions launch from subdirectories of the HOME. The fallback chain ends at the **absolute HOME path**, embedded at authoring time — `.mcp.json` is machine-local, so a literal path is correct.
3. **Pin the client version.** Unpinned `npx -y mcp-remote` re-resolves latest each spawn and drifts behavior between sessions.
4. **Bare `$VAR` only, never `${…}`.** The Claude Code host interpolates `${VAR}` in `.mcp.json` *before* the shell sees the command, so `${A:-B}` silently becomes empty text. All shell logic uses bare `$VAR` + `[ -z ]` chains.

(Why not Claude Code's native `"type": "http"` remote config? It avoids `mcp-remote` entirely, but its `headers` can only expand tokens from the host process env — the credential would have to move out of the deny-gated secret store into `settings.local.json`. The wrapper keeps secrets where they belong.)

**Walk:**

1. Collect: server name (kebab-case, e.g. `acme-telemetry`), remote URL, and secret key name (upper-snake, `MCP_<NAME>_TOKEN` convention).
2. Ensure the secret store exists (§D.1) and tell the user to add the `MCP_<NAME>_TOKEN=<value>` line in their editor — same never-in-chat rule as every other credential.
3. Merge this entry into `$MCP_FILE` (create `{"mcpServers": {}}` if the file is missing; never clobber existing servers), substituting `<server-name>`, `<TOKEN_KEY>`, `<REMOTE_URL>`, and the literal resolved `$HOME_DIR`:

```json
"<server-name>": {
  "command": "sh",
  "args": [
    "-c",
    "set -a; d=\"$AGENT_HOME\"; [ -z \"$d\" ] && d=\"<HOME_DIR>\"; f=\"$d/.state/secrets/.env\"; [ -f \"$f\" ] && . \"$f\"; set +a; [ -z \"$<TOKEN_KEY>\" ] && { echo \"<server-name>: <TOKEN_KEY> empty (secrets not loaded from $f) — refusing to start so mcp-remote can't open browser OAuth\" >&2; exit 1; }; exec npx -y mcp-remote@0.1.37 <REMOTE_URL> --header \"Authorization: Bearer $<TOKEN_KEY>\""
  ]
}
```

   **Native Windows** (no WSL2 — WSL2 homes use the POSIX form above as-is): same four rules, expressed in pwsh 7+ (`pwsh`, never `powershell.exe`, per the platform doctrine). Unverified on a real Windows box — it follows the house native-Windows pattern and fails loud if `pwsh` is absent:

```json
"<server-name>": {
  "command": "pwsh",
  "args": [
    "-NoProfile",
    "-Command",
    "$d = $env:AGENT_HOME; if (-not $d) { $d = '<HOME_DIR>' }; $f = Join-Path $d '.state/secrets/.env'; if (Test-Path $f) { Get-Content $f | ForEach-Object { if ($_ -match '^([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { Set-Item ('Env:' + $Matches[1]) $Matches[2] } } }; if (-not $env:<TOKEN_KEY>) { [Console]::Error.WriteLine('<server-name>: <TOKEN_KEY> empty (secrets not loaded from ' + $f + ') - refusing to start so mcp-remote cannot open browser OAuth'); exit 1 }; npx -y mcp-remote@0.1.37 <REMOTE_URL> --header ('Authorization: Bearer ' + $env:<TOKEN_KEY>)"
  ]
}
```

4. Parse-check the result (`bun -e 'JSON.parse(...)'` — silent parsers fake green).
5. Tool permissions, if the operator wants any pre-granted, use the plain `mcp__<server-name>__<tool>` form (§E) — HOME-registered servers don't get the plugin namespace prefix.
6. Restart Claude Code sessions to pick the server up. If the token line isn't filled yet, the server shows as failed in `/mcp` with the stderr message above — expected, harmless, and exactly the failure mode the wrapper guarantees.

---

## Section F — Install third-party skill libraries

The plugin ships AgentLayer-authored skills only. For community-maintained skill libraries, defer to **[skills.sh](https://skills.sh)** — a cross-agent skill registry (Claude Code, Codex, Cursor, Copilot, Windsurf) maintained by Vercel Labs. One CLI, registry-tracked versions, symlink-based installs so upstream updates propagate automatically.

The install command is:

```bash
cd "$HOME_DIR"
bunx skills add <owner/repo> -a claude-code -y
```

What that does:
- `-a claude-code` — target Claude Code's skill format only
- `-y` — skip confirmation prompts (we already asked via `AskUserQuestion`)
- Default install (no `-g`) → project-scope, lands in `$HOME_DIR/.claude/skills/` because that's the current `cwd`
- Symlinks by default → upstream updates propagate via the skills.sh CLI's own update flow without re-walking this section

### F.1 Pick libraries

`AskUserQuestion` (**multi-select**):

> **Which third-party skill libraries to install?**
> Installed via [skills.sh](https://skills.sh) into `<HOME>/.claude/skills/`. Each library's upstream LICENSE travels with the install.
>
> - ☐ **`aaron-he-zhu/seo-geo-claude-skills`** (Apache-2.0) — 20-skill SEO + GEO library: `content-quality-auditor` (80-item CORE-EEAT audit), `seo-content-writer`, `content-refresher`, `domain-authority-auditor`, and more.
> - ☐ **`coreyhaines31/marketingskills`** (check upstream LICENSE) — 23 marketing playbooks: CRO, SEO, copy, analytics, experiments, pricing, launches, ads, social.

If nothing ticked, return to Step 1.

### F.2 Per-library install

For each ticked library:

```bash
cd "$HOME_DIR" && bunx skills add <owner/repo> -a claude-code -y
```

Capture the CLI's output. On success it lists the skills it installed and the destination paths. On failure (network, cache permission, missing repo) — surface the error to the user, suggest manual `bunx skills list <owner/repo>` to verify the repo + permissions, and move on to the next ticked library.

### F.3 Show what landed

After all installs, run:

```bash
ls -la "$HOME_DIR/.claude/skills/" | grep -v '^total' | tail -n +2
```

And for each newly-installed skill, show its LICENSE provenance:

```bash
for sym in "$HOME_DIR/.claude/skills"/*; do
  if [ -L "$sym" ]; then
    target=$(readlink "$sym")
    license_line=$(test -f "$target/../LICENSE" && head -1 "$target/../LICENSE" || echo "(no LICENSE at upstream root)")
    echo "$(basename "$sym")  →  $target"
    echo "    license: $license_line"
  fi
done
```

(skills.sh installs as symlinks, so `readlink` reveals where the underlying clone lives in the skills.sh cache — useful for the user to inspect or `git pull` manually.)

### F.4 Update / uninstall semantics

- **Update an installed library**: re-run `bunx skills add <owner/repo> -a claude-code -y` from `$HOME_DIR`. skills.sh pulls latest upstream into its cache; the symlink in `<HOME>/.claude/skills/` keeps pointing at the same path, so the freshness shows immediately.
- **Uninstall a library**: `bunx skills remove <owner/repo> -a claude-code` (if supported), or fall back to deleting the symlinks: `rm "$HOME_DIR/.claude/skills/<skill-name>"`. The skills.sh cache stays; that's fine — it's reusable.
- **List installed**: `bunx skills list` from `$HOME_DIR`.

### F.5 Trust model

> By installing a third-party library you're accepting that its skill bodies execute in your session with your `permissions.allow` grants. skills.sh maintains a leaderboard and metadata but does not vet skill behavior. Treat each `bunx skills add` like a package install — read the LICENSE, scan the SKILL.md files, prefer libraries that pin versions / have active maintenance.

### F.6 Summary

Print per library: install status + symlink path + upstream LICENSE first-line. Remind the user the symlink means upstream changes flow through on next `bunx skills add` of the same repo (or whenever skills.sh's CLI runs its update cycle).

---


## Section C — Deconfigure a skill pack

The Remove branch of Step 2 runs each picked row's `**<label> deconfigure:**` entry below. Confirm once, naming every pack about to be removed and what each removal takes out, before running any.

### C.2 Deconfigure actions

**SEO deconfigure:**
- Revoke SEO-gated MCP tool grants from `$PROJECT_SETTINGS` → `permissions.allow` (§E remove helper): `serpapi_search`, `open_page_rank`, `gsc_inspect`, `gsc_query`, `gsc_sites`, `page_speed_audit`, `page_speed_psi`, `google_auth`. These were added by the SEO activation walk; the always-on core (`ping`, `compile_*`, `task_*`, `links_rewrite`, `memory_prune`) stays.
- Revoke any `Bash(curl https://<host>/*)` or `Bash(curl * https://<host>/*)` entries — those were the host-scoped curl grants written when SEO was activated. To know which host, read `GSC_SITE_URL` from `$SETTINGS_FILE` before deciding (next step) and normalise the same way the configure flow did. If `GSC_SITE_URL` is already empty, fall back to scanning `permissions.allow` for any `Bash(curl *)` entry and ask the user before removing.
- `AskUserQuestion`: "Also remove `SERPAPI_KEY`, `OPENPAGERANK_API_KEY` (from `.state/secrets/.env`) and `GSC_SITE_URL` (from `settings.local.json`)?" (Yes/No)
- If yes: tell the user to delete the `SERPAPI_KEY` + `OPENPAGERANK_API_KEY` lines from `.state/secrets/.env` in their editor (§D.1 — Claude can't edit the gated file), and delete `GSC_SITE_URL` from `$SETTINGS_FILE` `env` directly (§D.2 remove, Claude-writable).

**Browser deconfigure:**
- Revoke Browser-gated MCP tool grants from `permissions.allow` (§E remove helper): `web_search`, `web_read`, `browser_screenshot`, `browser_pdf`, `browser_markdown`, `browser_record`, `browser_flows`. Always-on core stays.
- `AskUserQuestion`: "Remove `PERPLEXITY_API_KEY` from `.state/secrets/.env`?" (Yes/No). If yes, tell the user to delete that line in their editor (§D.1 — Claude can't edit the gated file).
- Do **not** touch `$MCP_FILE` — `web_search` lives inside the `agent` MCP server, not a project-registered server.
- Remind user: playwright + chromium stay installed (part of plugin base deps); only the permission grants get removed.

**Database deconfigure:**
- Revoke the db tool grants from `permissions.allow` (§E remove helper): `database_list`, `database_query`, `database_schema`, `database_fork`. Always-on core stays.
- `AskUserQuestion`: "Also remove your `AGENT_DB_*` connection lines from `.state/secrets/.env`?" (Yes / No). Claude can't read the gated file, so it can't list them — if yes, tell the user to delete any `AGENT_DB_*` lines they no longer want from `.state/secrets/.env` in their editor (warn that removing one discards a connection string). If no, leave them (harmless once the perms are revoked).

**GitHub deconfigure:**
- Revoke the GitHub tool grants from `permissions.allow` (§E remove helper): `github_pr_list`, `github_pr_view`, `github_pr_comments`, `github_pr_diff`, `github_pr_checks`, `github_run_list`, `github_run_view`, `github_run_log`, `github_issue_list`, `github_issue_view`, `github_sweep`, `github_fast_forward`, `github_issue_create`, `github_issue_comment`, `github_issue_update`, `github_pr_update`, `github_comment_update`. Always-on core stays.
- Note: this also disables `sync` step 0, so the code checkouts stop being fast-forwarded (the rest of the sync chain is unaffected).
- `AskUserQuestion`: "Also remove the GitHub tokens from `.state/secrets/.env`?" (Yes/No). If yes, tell the user to delete `GITHUB_TOKEN` and every `GITHUB_TOKEN_<OWNER>` line in their editor (§D.1 — Claude can't edit the gated file). If no, leave them (harmless once the perms are revoked).
- `AskUserQuestion`: "Let the agent run `gh` in its own shell again?" (No, keep it denied (Recommended) / Yes). Only on yes, remove `Bash(gh)` and `Bash(gh *)` from `permissions.deny` (§E deny helper, remove), then run `codex_setup` if `<HOME>/.codex/hooks.json` exists so Codex's forbidden rule goes too; removing a deny widens what the agent can run, so it is never the default.
- The operator's `gh auth login` is theirs: `gh auth logout` ends it.

**Helpdesk deconfigure:**
- Revoke `helpdesk_connections`, `helpdesk_tickets`, `helpdesk_ticket`, `helpdesk_attachment`, `helpdesk_accounts`, `helpdesk_lookups`, `helpdesk_stats`, `helpdesk_note` and `helpdesk_assign` from `permissions.allow` (§E remove helper).
- `AskUserQuestion`: "Also remove the helpdesk keys?" (Yes/No). If yes, delete `SUPPORTCANDY_URL` and `SUPPORTCANDY_USERNAME` and every `_<NAME>` variant from `$SETTINGS_FILE` `env` (§D.2), and tell the user to delete `SUPPORTCANDY_APP_PASSWORD` and `PYLON_API_TOKEN`, with every `_<NAME>` variant, from `.state/secrets/.env` in their editor (§D.1).
- Remind them the WordPress user and its application password still exist on the site: revoke the password under Users → that user → Application Passwords.
- Queue profiles (`projects/*/helpdesk.md`) stay, but a `schedule` in one keeps sync nudging routines the revoked tools can't run. `AskUserQuestion`: "Stop sync's helpdesk nudges?" (Yes/No). If yes, remove the `schedule` line from each profile that has one, and leave the rest of the profile as written.

**App Store deconfigure:**
- Revoke `appstore_reviews` from `permissions.allow` (§E remove helper). There are no keys. `.state/appstore/` holds only what the tool learned about storefronts; leave it unless the operator asks.

**Slack deconfigure:**
- Revoke the seven `slack_*` tool grants (`slack_whoami`, `slack_channels`, `slack_history`, `slack_batch_history`, `slack_thread`, `slack_search`, `slack_waiting`), `WebFetch(domain:slack.com)` and `Skill(agentlayer:slack)` from `permissions.allow` (§E remove helper).
- `AskUserQuestion`: "Delete your local Slack token at `<HOME>/.state/secrets/slack/slack-tokens.json`?" (Yes/No). The file is deny-gated, so on yes hand the operator `rm -f <HOME_DIR>/.state/secrets/slack/slack-tokens.json` to run themselves. Tokens are per account, so teammates are unaffected. To revoke on Slack's side too: the workspace's **Authorized apps** settings → the app → **Revoke**.
- `AGENT_SLACK_CLIENT_ID` and `knowledge/concepts/slack-channels.md` stay: the first is public and shared by the workspace, the second is the operator's.

**Notes deconfigure:**
- Set `AGENT_NOTES_SCOUT` to `false` in `$SETTINGS_FILE`'s `env` (§D.2); scouting stops at the heartbeat's next tick. Notes already sent stay in the list.
- `AskUserQuestion`: "Also delete `knowledge/public.md`?" (Yes/No). Default to keeping it: it holds nothing private, and turning scouting on again reuses it.

**cmux deconfigure:**
- Hand the operator `bun "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" cmux sidebar remove --home="<HOME_DIR>"` to run in their own terminal (the sandbox can't write `~/.config/cmux/`). Other homes stay in the sidebar; when this was the last one the file is deleted, and `cmux right-sidebar set files` picks another right sidebar.

**Third-party libraries deconfigure:** for each library the operator names (list them with `bunx skills list` from `$HOME_DIR`), follow F.4's uninstall.

**Xcode deconfigure:**
- Remove the `xcode` entry from `$MCP_FILE` `mcpServers` (leave every other server alone), then parse-check the result. If `<HOME>/.codex/hooks.json` exists, run the `codex_setup` MCP tool afterwards: it regenerates `[mcp_servers.xcode]` from `$MCP_FILE`, so with the entry gone the table goes with it. Never hand-edit that table.
- Revoke `mcp__xcode__*` and `mcp__xcode__DocumentationSearch` from `permissions.allow` (§E remove helper), plus `Bash(xcodebuild *)`, `Bash(xcrun simctl *)`, `Bash(xcrun xctrace *)` and `Bash(xcrun mcp-server status)`.
- **Leave every `permissions.ask` entry in place** — the `mcp__xcode__` one and the six Bash ones. They gate arbitrary code execution, simulator destruction and the upload path; keeping them costs nothing once the server is gone, and removing them is the one change here that *widens* what can happen silently. Say so rather than asking.
- `AskUserQuestion`: "Also delete the seeded rules `.claude/rules/xcode.md` and `xcode-project.md`?" (Yes/No). Default to keeping them — they're instruction-only and harmless without the server, and the operator may have edited them.
- Tell the operator the two steps they own are also theirs to undo, and that neither is done for them: remove `"xcrun simctl *"`, `"xcodebuild *"` and `"xcrun xctrace *"` from `sandbox.excludedCommands` in `.claude/settings.json`, and, to revoke this harness's access to the headless server, `sudo xcrun mcp-server deny <id>` with the agent id that `xcrun mcp-server status` lists (Claude Code and Codex are separate ids). `sudo xcrun mcp-server disable` is the wider switch: it turns headless mode off for every agent on the box, not just this home.

Print summary of what was removed.

---

## Section D — Helper: write keys (secrets → `.state/secrets/.env`, private config → `settings.local.json`)

**Route by sensitivity.** Credentials (API keys, DB connection strings) go to the deny-gated
dotenv `$SECRETS_ENV` (the secret store); private config (`GSC_SITE_URL`, codebase paths,
tunables) goes to the `env` block of `$SETTINGS_FILE`. Each store has an **ensure placeholder**
(used by pack walks) and a **set value** variant (migration only — **never** in response to a chat paste).

### D.1 — Secrets → `$SECRETS_ENV` (dotenv) — for every API key + `AGENT_DB_*`

`$SECRETS_ENV` is **deny-gated**: once `/init`'s rules are active, both the Read tool and Bash
`cat`/`grep` on `.state/secrets/**` are blocked — Claude cannot read it, by design. So this walk
does **not** read or rewrite the file. It only ensures the store **exists** (a write-only op) and
then tells the **user** which lines to add or remove in their editor. This extends the standing
"secret *values* are user-filled via editor, never in chat" rule to the key lines themselves.

**Ensure the store exists** (idempotent, write-only — never reads content):

```bash
mkdir -p "$HOME_DIR/.state/secrets" && chmod 700 "$HOME_DIR/.state/secrets"
touch "$HOME_DIR/.state/secrets/.env" && chmod 600 "$HOME_DIR/.state/secrets/.env"
```

`touch` creates an empty file if absent and leaves an existing one's contents untouched — no
clobber, no read. (`chmod` is a no-op on Windows — `TODO(windows)`.)

**Tell the user what to add** — surface the exact `KEY=value` lines for `.state/secrets/.env`, e.g.:

```
SERPAPI_KEY=<your key>
OPENPAGERANK_API_KEY=<your key>
AGENT_DB_MAIN=<postgres connection string>
```

Never paste the values in chat. The agent's config loader reads the file at boot and surfaces the keys
into `process.env`; ad-hoc Bash that Claude spawns never loads it — that's the point.

**Deactivation** — tell the user to delete the matching `KEY=` line(s) from `.state/secrets/.env`
in their editor. Claude can't edit (or even read) the gated file, so this is always a user step.

### D.2 — Private config → `$SETTINGS_FILE` `env` (JSON) — `GSC_SITE_URL`, `AGENT_SLACK_CLIENT_ID` + tunables only

**Ensure placeholder**: read `$SETTINGS_FILE` (start `{}` if absent); ensure `env` is an object; if `env[KEY]` is undefined set `env[KEY] = ""`; write back 2-space indent. **Set value**: set `env[KEY] = value`. **Remove**: `delete env[KEY]`.

```json
{ "env": { "GSC_SITE_URL": "https://example.com/", "AGENT_CODE_PATH": "..." } }
```

Claude Code loads `$SETTINGS_FILE` when opening CC in `$HOME_DIR` (or a subdir); its `env` keys become env vars in every session there — which is exactly why secrets must NOT live here.

---

## Section E — Helper: grant/revoke tool permissions in `settings.json`

When a pack/skill is configured, write its tools into `$PROJECT_SETTINGS` → `permissions.allow` so Claude Code stops asking the user to confirm each call.

**Grant** (add entries — dedup, preserve existing):

1. Read `$PROJECT_SETTINGS`. If it doesn't exist, start with `{}`. Preserve every key it already has.
2. Ensure `permissions` is an object and `permissions.allow` is an array — initialize if missing.
3. For each entry in the input list: if it's **not already** in `permissions.allow`, push it. Don't add duplicates.
4. Sort `permissions.allow` alphabetically (deterministic diffs).
5. Write back with 2-space indent.

Example final shape — `/init` always-on baseline + both SEO and Browser activated, with SEO setting `GSC_SITE_URL=https://example.com/`. `/init` writes the core Bash patterns, the always-on `agent` MCP entries, and the core skill grant (`setup-worktree`); this skill appends the pack-gated MCP entries (SEO, Browser) and the host-scoped curl pair when SEO's `GSC_SITE_URL` is set:

```json
{
  "$schema": "https://json.schemastore.org/claude-code-settings.json",
  "permissions": {
    "allow": [
      "Bash(cat *)",
      "Bash(curl * https://example.com/*)",
      "Bash(curl https://example.com/*)",
      "Bash(date)",
      "Bash(date *)",
      "Bash(echo *)",
      "Bash(find *)",
      "Bash(git config user.email)",
      "Bash(git config user.name)",
      "Bash(git diff *)",
      "Bash(git log *)",
      "Bash(git status)",
      "Bash(git status *)",
      "Bash(ls)",
      "Bash(ls *)",
      "Bash(mkdir -p *)",
      "Bash(readlink *)",
      "Bash(test *)",
      "mcp__plugin_agentlayer_agent__browser_flows",
      "mcp__plugin_agentlayer_agent__browser_markdown",
      "mcp__plugin_agentlayer_agent__browser_pdf",
      "mcp__plugin_agentlayer_agent__browser_record",
      "mcp__plugin_agentlayer_agent__browser_screenshot",
      "mcp__plugin_agentlayer_agent__capture",
      "mcp__plugin_agentlayer_agent__compile_next",
      "mcp__plugin_agentlayer_agent__compile_status",
      "mcp__plugin_agentlayer_agent__compile_write",
      "mcp__plugin_agentlayer_agent__dashboard",
      "mcp__plugin_agentlayer_agent__google_auth",
      "mcp__plugin_agentlayer_agent__gsc_inspect",
      "mcp__plugin_agentlayer_agent__gsc_query",
      "mcp__plugin_agentlayer_agent__gsc_sites",
      "mcp__plugin_agentlayer_agent__knowledge_lint",
      "mcp__plugin_agentlayer_agent__links_rewrite",
      "mcp__plugin_agentlayer_agent__memory_prune",
      "mcp__plugin_agentlayer_agent__open_page_rank",
      "mcp__plugin_agentlayer_agent__page_speed_audit",
      "mcp__plugin_agentlayer_agent__page_speed_psi",
      "mcp__plugin_agentlayer_agent__ping",
      "mcp__plugin_agentlayer_agent__report_write",
      "mcp__plugin_agentlayer_agent__serpapi_search",
      "mcp__plugin_agentlayer_agent__setup_worktree",
      "mcp__plugin_agentlayer_agent__task_close",
      "mcp__plugin_agentlayer_agent__task_create",
      "mcp__plugin_agentlayer_agent__task_get",
      "mcp__plugin_agentlayer_agent__task_query",
      "mcp__plugin_agentlayer_agent__task_scan",
      "mcp__plugin_agentlayer_agent__task_thread",
      "mcp__plugin_agentlayer_agent__task_update",
      "mcp__plugin_agentlayer_agent__web_read",
      "mcp__plugin_agentlayer_agent__web_search",
      "Skill(agentlayer:setup-worktree)"
    ]
  }
}
```

**Prefix rule** (use this whenever you need to know how a tool surfaces to permissions.allow):
- Plugin-bundled MCP tools (from the plugin manifest's `mcpServers.<name>`): `mcp__plugin_agentlayer_<server>__<tool>`. The plugin bundles a single server: `agent` (its tools include `web_search`, which wraps the Perplexity Search API, and the `github_*` tools).
- Standalone MCP servers registered in `<HOME>/.mcp.json` (the Xcode pack's `xcode` server, plus any the user adds): `mcp__<server>__<tool>`

**Revoke** (remove entries — deconfigure path):

1. Read `$PROJECT_SETTINGS`. If `permissions.allow` doesn't exist, no-op.
2. Filter out the entries to revoke. Keep the array sorted.
3. If `permissions.allow` ends up empty, you can leave `[]` or drop the `permissions` block — both work.
4. Write back.

**Deny** (a pack that routes a capability through its tools, such as GitHub's `Bash(gh)` / `Bash(gh *)`): the same steps as Grant and Revoke, on `permissions.deny` instead of `permissions.allow`. Deny wins over `ask` and `allow` in every mode, so only write entries the pack's walk names.

**Why `settings.json` (not `settings.local.json`):** these aren't secrets — they're "the user opted into this pack, so its tools shouldn't trigger a confirm prompt." Putting them in `settings.json` keeps them committable (no harm in sharing across machines if the user clones their agent home).

---

## Notes

- **Pack skills are plugin-bundled.** They live in `<plugin>/skills/` and load whenever the plugin is enabled. This skill never copies them — copying would mean stale forks that don't get plugin updates. Section C ("Deconfigure") removes the configuration (keys, MCP, permissions) but cannot remove the skill markdown files themselves — those go with the plugin.
- **The Xcode pack ships no skills at all.** It is an integration pack: an MCP registration, a permission posture, a sandbox note the operator applies, two coding rules, and two repo scaffolds. Deep Apple guidance (concurrency, Swift Testing, WidgetKit, App Intents, SwiftData, SwiftUI performance) lives in separately-authored MIT skills that install per repo via Section F, not in this plugin — bundling them would bloat skill routing for every home, and a third-party skill is prompt content that deserves a read-before-install decision each time.
- **Idempotent.** Re-running configure for the same pack: ask whether to update keys/permissions or skip. Re-running with new env values overwrites previous.
- **No secrets in stdout/stderr.** When asking for an API key, don't echo it back in confirmation messages — just say "Key saved." Logs that pass through stderr should never carry the key value.
- **Project-scoped keys.** `settings.local.json` is gitignored by Claude Code's defaults. If the user has their `$HOME_DIR` in a git repo, double-check `.gitignore` includes `.claude/settings.local.json`.
- **Third-party libraries (Section F) install via skills.sh** into `<HOME>/.claude/skills/` as symlinks into the skills.sh cache. Restart Claude Code (or `/reload-skills`) to load.
- **Custom skill authoring** lives in Claude Code's native `skill-creator` plugin, not here.
