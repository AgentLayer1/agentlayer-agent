---
name: configure-skills
description: Set up, change or remove the agent's optional packs (Browser, Search, Media, Video, SEO, Notes, GitHub, Database, API, Xcode, Codex, Antigravity, Helpdesk, App Store, Slack, cmux, Finances, Third-party libraries, Remote MCP servers, Claude account, Secret store), starting from what this home has. Pack skills ship with the plugin; this wires up their API keys, MCP servers, database connections, coding rules and tool permissions. Runs after /agentlayer:init or any time. Triggers on "set up the SEO pack", "add my SerpAPI key", "move my keys to Keychain", "turn off the database pack", or /configure-skills.
allowed-tools: Read, Write, Edit, AskUserQuestion, mcp__plugin_agentlayer_agent__codex_setup, mcp__plugin_agentlayer_agent__video_engines, mcp__plugin_agentlayer_agent__video_setup, Bash(mkdir *), Bash(cat *), Bash(cp *), Bash(ls *), Bash(rm *), Bash(rmdir *), Bash(bunx skills *), Bash(test *), Bash(head *), Bash(command -v *), Bash(bun -e *), Bash(sw_vers *), Bash(xcode-select -p), Bash(xcodebuild -version), Bash(xcrun -f *), Bash(xcrun mcp-server status), Bash(bun *src/cli.ts notes public*), Bash(bun *skills/finances/scripts/*), Bash(bun *skills/init/scripts/*-user-config.ts *)
---

# Configure Skills

> **Plugin root:** `${CLAUDE_PLUGIN_ROOT}`. Claude Code writes the real path there when it loads this file; Codex leaves it unfilled, and there the plugin root is the one the session context names, or, in a session without one, this skill's base directory two levels up (the `<skill>` block's `<path>`). Playbook commands write `<plugin root>`: put this path in its place before running one, since no shell fills it in.

> **Wiring writes.** Every write into the home's wiring (`.claude/`, `.codex/`, `.agents/`, `.mcp.json`) is a `Write (wiring)`, however a step spells it (`Write`, `Edit`, `cp`, a redirect).

This skill manages the agent's optional packs. It starts from what this home already has (the `packs_status` tool), then installs what's new, finishes or changes what's set up, or takes a pack out. A pack's walk writes its keys' place, registers its MCP server, sets up its connections, seeds its rules and grants its tool permissions; the pack's skills themselves already ship with the plugin.

> **What this skill does NOT do:** copy pack skills around. The `seo` skill, `wordpress-rest` (and the Browser pack's underlying MCP tools) are part of the plugin itself, `<plugin>/skills/*` auto-loads when the plugin is enabled. Configuring a pack means setting up the keys/servers/permissions those skills need to actually work. For authoring brand-new custom skills, use Claude Code's native `skill-creator` plugin (the agent does not duplicate that surface). Third-party skill libraries install via skills.sh (the [libraries](references/playbooks/libraries.md) playbook).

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
- `$SKILLS_DIR` → where third-party skill libraries land. Pack skills do NOT live here, they live in the plugin source.

The `NOT_AN_AGENT_HOME` probe above is the only setup check — don't add a second one keyed
on the manual's filename: a missing manual doesn't make a home uninitialized, and telling that
operator to run init would offer to overwrite the identity files they already have.
The data dir is the marker; it is the same one the resolver and every runtime guard use.

---

## Step 1 — See what's set up, then pick a branch

Call `packs_status` and keep the rows with `available: true` (a pack this machine can't run is never shown, such as Xcode off a Mac, or Codex and Antigravity where their CLI isn't installed). Open with one line from their `state`, for example:

> ✅ 5 set up · ◐ 1 half-done · ○ 8 you can add

When the operator asks about the keys themselves rather than a pack (add a key outside the file, move their keys to Keychain or the OS store, where their keys live, remove a key), follow the [secret store](references/playbooks/secret-store.md) playbook instead of the table. Putting this agent on its own Claude account, or off it, is the [Claude account](references/playbooks/claude-account.md) playbook.

When the operator already named a pack or a branch ("set up the SEO pack", "add my SerpAPI key", "turn off the database pack"), go straight to that pack's playbook (Step 2 says where it is) and its `## Set up` or `## Remove`. Otherwise `AskUserQuestion` (single-select), leaving out a branch with no rows:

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
- **Status** is `○ new`, `◐ needs: <missing>` for a half-done pack, or `✅ set up`, followed by `· optional: <optional>` when that list isn't empty. Name at most two items of a list, then `+<n> more`: a long cell makes the terminal draw the whole group as cards instead of a table.
- Leave out a group with no rows in this branch.

Then ask in one line: *"Reply with the numbers (`2, 5`), a group (`all of Code`), `recommended`, or `none`."*

Each row's `walk` names its playbook, `references/playbooks/<walk>.md`: `## Set up` is the pack's walk, and `## Remove` takes it out again when the row is `removable`. Read a playbook when its row comes up, not before. Run the picked rows in table order:

- **Install, or finish a half-done pack:** follow the playbook's `## Set up`. For a half-done pack, start by saying what's missing and skip the steps whose part is already there.
- **Change a set-up pack:** before its walk, `AskUserQuestion`: **Update a key or setting**, **Add another connection** (Database, Helpdesk, GitHub token per owner, Remote MCP server, only where the walk supports more than one), **Re-run the whole walk**, or Cancel. Then do only that part of the walk.
- **Remove:** confirm once, naming every pack about to be removed and what each removal takes out, then follow each playbook's `## Remove` and print a summary of what was removed.

Nothing picked returns to Step 1. After the last walk, call `packs_status` again and show the rows that changed, old status → new.

---

## §D — Helper: write keys (secrets → `.state/secrets/.env`, private config → `settings.local.json`)

**Route by sensitivity.** Credentials (API keys, DB connection strings) go to the deny-gated
dotenv `$SECRETS_ENV` (or the secret store it can point at); private config (`GSC_SITE_URL`, codebase paths,
tunables) goes to the `env` block of `$SETTINGS_FILE`. The operator writes every secret (§D.1); `$SETTINGS_FILE` has an
**ensure placeholder** (used by pack walks) and a **set value** variant (migration only — **never** in response to a
chat paste).

### D.1 — Secrets → `$SECRETS_ENV` (dotenv) — for every API key + `AGENT_DB_*`

`$SECRETS_ENV` is **deny-gated**: once `/init`'s rules are active, Claude can neither read nor write
anything under `.state/secrets/`, not with its file tools and not from Bash, by design. So this walk
never touches the file: it tells the **user** which lines to add or remove in their editor. `packs_status`
(Step 1) creates the file, empty and readable by its owner alone, when it's missing. This extends the
standing "secret *values* are user-filled via editor, never in chat" rule to the key lines themselves.

Every pack walk writes its secret keys through this section, so the walk names the keys and this section renders
them.

**Keys go in the file.** Surface the exact `KEY=value` lines to add to `.state/secrets/.env` in their editor, e.g.:

```
SERPAPI_KEY=<your key>
OPENPAGERANK_API_KEY=<your key>
AGENT_DB_MAIN=<postgres connection string>
```

Never offer the system's secret store during a pack walk. It's for operators who ask for it: the Secret store row, or
a request to add or move a key there, follows the [secret store](references/playbooks/secret-store.md) playbook.

Never paste the values in chat. The agent's tools read the file when a session starts, and a key kept in the secret store
when a tool first needs it; ad-hoc Bash that Claude spawns never loads either, which is the point.

**Remove** — tell the user to delete the matching `KEY=` lines from `.state/secrets/.env` in their editor. A line
that reads `@secret:…` is in the secret store: hand over the secret store playbook's `keys delete <KEY>` line for it
instead, which removes the line and the stored value. Claude can't edit (or even read) the gated file, so this is
always a user step.

### D.2 — Private config → `$SETTINGS_FILE` `env` (JSON) — `GSC_SITE_URL`, `AGENT_SLACK_CLIENT_ID` + tunables only

**Ensure placeholder**: read `$SETTINGS_FILE` (start `{}` if absent); ensure `env` is an object; if `env[KEY]` is undefined set `env[KEY] = ""`; write back 2-space indent. **Set value**: set `env[KEY] = value`. **Remove**: `delete env[KEY]`.

```json
{ "env": { "GSC_SITE_URL": "https://example.com/", "AGENT_CODE_PATH": "..." } }
```

Claude Code loads `$SETTINGS_FILE` when opening CC in `$HOME_DIR` (or a subdir); its `env` keys become env vars in every session there — which is exactly why secrets must NOT live here.

---

## §E — Helper: grant/revoke tool permissions in `settings.json`

When a pack/skill is configured, write its tools into `$PROJECT_SETTINGS` → `permissions.allow` so Claude Code stops asking the user to confirm each call.

**Grant** (add entries — dedup, preserve existing):

1. Read `$PROJECT_SETTINGS`. If it doesn't exist, start with `{}`. Preserve every key it already has.
2. Ensure `permissions` is an object and `permissions.allow` is an array — initialize if missing.
3. For each entry in the input list: if it's **not already** in `permissions.allow`, push it. Don't add duplicates.
4. Sort `permissions.allow` alphabetically (deterministic diffs).
5. Write back with 2-space indent.

**Prefix rule** (use this whenever you need to know how a tool surfaces to permissions.allow):
- Plugin-bundled MCP tools (from the plugin manifest's `mcpServers.<name>`): `mcp__plugin_agentlayer_<server>__<tool>`. The plugin bundles a single server: `agent` (its tools include `web_search`, which wraps the Perplexity Search API, and the `github_*` tools).
- Standalone MCP servers registered in `<HOME>/.mcp.json` (the Xcode pack's `xcode` server, plus any the user adds): `mcp__<server>__<tool>`

**Revoke** (remove entries — deconfigure path):

1. Read `$PROJECT_SETTINGS`. If `permissions.allow` doesn't exist, no-op.
2. Filter out the entries to revoke. Keep the array sorted.
3. If `permissions.allow` ends up empty, you can leave `[]` or drop the `permissions` block — both work.
4. Write back.

**Ask** (a call that must wait for the operator every time, such as the Xcode pack's debugger and upload commands): the same steps as Grant and Revoke, on `permissions.ask`.

**Deny** (a pack that routes a capability through its tools, such as GitHub's `Bash(gh)` / `Bash(gh *)`): the same steps as Grant and Revoke, on `permissions.deny` instead of `permissions.allow`. Deny wins over `ask` and `allow` in every mode, so only write entries the pack's walk names.

**Why `settings.json` (not `settings.local.json`):** these aren't secrets — they're "the user opted into this pack, so its tools shouldn't trigger a confirm prompt." Putting them in `settings.json` keeps them committable (no harm in sharing across machines if the user clones their agent home).

---

## Notes

- **Pack skills are plugin-bundled.** They live in `<plugin>/skills/` and load whenever the plugin is enabled. This skill never copies them — copying would mean stale forks that don't get plugin updates. A playbook's `## Remove` takes out the configuration (keys, MCP, permissions) but cannot remove the skill markdown files themselves — those go with the plugin.
- **No secret values in chat or output.** The operator adds every key in their editor; if one gets pasted anyway, never echo it back.
- **Project-scoped keys.** `settings.local.json` is gitignored by Claude Code's defaults. If the user has their `$HOME_DIR` in a git repo, double-check `.gitignore` includes `.claude/settings.local.json`.
- **Third-party libraries install via skills.sh** into `<HOME>/.claude/skills/` as symlinks into the skills.sh cache. Restart Claude Code (or `/reload-skills`) to load.
