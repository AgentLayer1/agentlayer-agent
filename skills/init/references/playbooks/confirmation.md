# Confirmation (Step 9)

## Step 9 — Confirmation

Print the same banner as Step 1 for visual continuity, with `===<NAME>=== <EMOJI>` standing alone on its line (no trailing word): the name this run settled on, in capitals, and its emoji (`OPPI` and 🐙 when the defaults were kept). The "Ready" line follows below, separated by a blank line.

````
```
 ╔═╗ ╔═╗ ╔═╗ ╔╗╔ ╔╦╗
 ╠═╣ ║ ╦ ║╣  ║║║  ║ 
 ╩ ╩ ╚═╝ ╚═╝ ╝╚╝  ╩ 
===<NAME>=== <EMOJI>
```
````

Then a blank line, then the **Ready** heading:

> 🟢 **Ready**

Blank line, then the status block as plain prose (one row per line, two-space gutter between label and value):

> ✅ Home          `<HOME_DIR>`
> ✅ Identity      SOUL.md · IDENTITY.md · USER.md
> ✅ Operating manual   `<MANUAL_PATH>` (+ `.claude/CLAUDE.md`, the Claude Code bridge that `@-imports` it and the above)
> ✅ Plugin reg    .claude/settings.local.json (auto-loads agentlayer next launch — no `--plugin-dir` needed)
> ✅ Status line   .claude/settings.local.json → `src/cli.ts statusline` (model · folder · branch / context · cost · time · rate limits; shows on relaunch)
> `<CODEX_HOOKS_ROW>`
> `<ANTIGRAVITY_ROW>`
> ✅ Knowledge     `<FACET_FILES_FILLED>/5` facets populated `<from blog · LinkedIn · GitHub, if Step 5 ran>`
> `<WORLD_ROW>`
> `<MOVE_IN_ROW>`
> ✅ Indexes       knowledge/index.md · knowledge/memory/index.md · projects/TASKS.md
> ✅ Dashboard     dashboard.html — open it in any browser; rebuilt by every sync or `/agentlayer:dashboard`
> ✅ Concepts      5 seeded: karpathy-wiki · markdown-native-task-management · self-evolution-loop · audit-premise-decay · agent-responsibilities
> `<SKILL_PACK_ROW>`
> `<HISTORY_ROW>`
> ✅ Privacy       telemetry, crash reports, /feedback and the session survey off (.claude/settings.json)
> ⏳ Training      on Free, Pro or Max, turn off **Help improve Claude**: claude.ai → your name → Settings → Privacy
> ⏳ Custom skills none — write your own with the `skill-creator` plugin

For `<CODEX_HOOKS_ROW>`: if Step 7c ran → `✅ Codex wiring  .codex/hooks.json (5 entries; trust them via /hooks) + .codex/config.toml (agentlayer MCP server, permission profile, status line, skills budget) + .codex/rules/agentlayer.rules (<n> prompt rules, <m> forbidden rules) · user-level keys: .state/updates/codex-user-config.md`; otherwise omit the row.

For `<ANTIGRAVITY_ROW>`: if Step 7d ran → `⏳ Antigravity   paste .state/updates/antigravity-user-config.md (plugins.json + settings.json), then start agy from this home`; otherwise omit the row.

For `<WORLD_ROW>`, from Step 5d: what landed, e.g. `✅ Your world    3 projects · roadmap draft · company profile · 4 documents in the inbox`; when every part was skipped → `⏳ Your world    nothing yet — drop documents into <KNOWLEDGE>/raw/inbox/ any time and run /agentlayer:knowledge-compile`.

For `<MOVE_IN_ROW>`, from Step 7e: what was brought or saved, e.g. `✅ Moving in     ChatGPT's memory in the inbox · 3 folders saved: say yes to Absorb your history after the relaunch`; when both parts were skipped or found nothing → `⏳ Moving in     nothing yet — say "bring my history" any time`.

For `<SKILL_PACK_ROW>`, render the row based on what Step 8 did. Note: "activated" here means permissions granted + `.state/secrets/.env` ensured (and the `GSC_SITE_URL` placeholder planted), not key values — those come from the user editing `.state/secrets/.env` (secrets) and `settings.local.json` (`GSC_SITE_URL`).
- If user skipped Step 8 entirely → `⏳ Skill packs   none activated — run /agentlayer:configure-skills later`
- If user activated any pack → `✅ Skill packs   <list, e.g. "SEO (perms granted; fill SERPAPI_KEY + OPENPAGERANK_API_KEY in .state/secrets/.env, GSC_SITE_URL in settings.local.json), Browser (perms granted), Search (perms granted; PERPLEXITY_API_KEY in .state/secrets/.env is optional), Database (perms granted; fill AGENT_DB_<NAME> in .state/secrets/.env), GitHub (perms granted; fill GITHUB_TOKEN_<OWNER> per repo owner in .state/secrets/.env), Xcode (xcode MCP server registered + rules seeded; three manual steps left — see .state/updates/xcode-sandbox.md, the sudo enablement and the Apple skills export)">`

For `<HISTORY_ROW>`: history turned on → `✅ History      on, kept in <gitDir> (a snapshot every sync)`; declined, or git not installed → `⏳ History      off — turn it on any time with /agentlayer:history`; stopped before the first snapshot (setup reported `refused` or `failed`) → `⏳ History      not started — finish it with /agentlayer:history`; the folder already had version history set up some other way (`managed-by-you`) → `✅ History      your own setup, left as it is`; its saved history is gone (`history-missing`) and the operator chose not to start over → `⏳ History      not started — start a new one with /agentlayer:history`.

Use ✅ for what landed and ⏳ for deferred (the hourglass implies "queued for later"). Don't list `<FACET_FILES_FILLED>/5` if Step 5 was skipped — just say "stubs only" instead.

For the operating-manual row:
- No collision: `<MANUAL_PATH>` = `AGENTS.md`
- Collision detected (pre-existing project AGENTS.md): `<MANUAL_PATH>` = `AGENTS.md (appended)` — also append a callout line:
  > ℹ️ Existing `AGENTS.md` detected at home — the agent's operating manual was appended below your content, and `.claude/CLAUDE.md` bridges it for Claude Code. Review the combined file once; your prior text is untouched.

**Carried from earlier steps.** Below the status block, quote what earlier steps sent here, each only when its step ran: the auto-mode block, verbatim, and the one line saying the code tree is writable (Step 7's [settings](settings.md)); the one optional line about Codex's status line and the model pair (Step 7c); the Antigravity note, verbatim, with its three facts (Step 7d); and the custom-folder paths from Step 5c. A seed bundle from Step 1c is applied after this confirmation.

Blank line, then the **Next** heading (same style as Ready), then the relaunch prose. **Important: the user must exit and relaunch** so the new `.claude/settings.json` and `.claude/settings.local.json` are picked up by Claude Code:

> 🚀 **Next**
>
> **Fill any secret/env values.** Two files, by sensitivity:
> - **Secrets → `<HOME_DIR>/.state/secrets/.env`** (0600, deny-gated, gitignored; the agent loads it into the environment at boot). If you ticked SEO / Search / Database at Step 8, the walk created this file — add the lines you need (it's deny-gated, so you fill it yourself):
>   - `PERPLEXITY_API_KEY` — Search pack: search works without it through the built-in web search; the key adds dated results with snippets and recency and country filters (sign up at https://perplexity.ai/settings/api)
>   - `SERPAPI_KEY` — SEO pack (https://serpapi.com); also searches the web for a heartbeat on Codex when there is no Perplexity key
>   - `OPENPAGERANK_API_KEY` — SEO pack (https://openpagerank.com)
>   - `AGENT_DB_<NAME>` — Database pack: one Postgres connection string per line
>   - `GITHUB_TOKEN_<OWNER>` — GitHub pack: one fine-grained, read-only PAT per repo owner (PRs·Issues·Metadata·Actions·Contents — NOT Workflows; there is no Checks permission for PATs), named for the owner (`my-org` → `GITHUB_TOKEN_MY_ORG`); `GITHUB_TOKEN` covers any owner without its own. Needs the `gh` CLI on PATH (`brew install gh`).
> - **Private config → `<HOME_DIR>/.claude/settings.local.json`** `env`: init wrote `AGENT_HOME_TIMEZONE` (your home base — sessions flag traveling when the machine timezone differs), plus `AGENT_CODE_PATH` / `AGENT_GIT_REPOS` if you gave a codebase path at Step 4b. Set `GSC_SITE_URL` here (your Search Console property — not a secret, and Bash-based SEO skills read it from here) before running `mcp__plugin_agentlayer_agent__google_auth`. For Google, drop the OAuth client JSON at `<HOME_DIR>/.state/secrets/google/google-oauth-client.json`.
>
> Didn't tick a pack at Step 8? Run `/agentlayer:configure-skills` later — it adds permissions, ensures `.state/secrets/.env` exists, and tells you the lines to add via your editor. Tools whose key is missing stay loaded but return "missing env var" if called — add the line any time later and the next session picks it up.
>
> **Always launch <AGENT_NAME> from its home — `<HOME_DIR>`.** The habit is `cd <HOME_DIR> && claude` every time. The home is then resolved from where you launched, and a session that `cd`s off into a repo mid-flight still resolves correctly, because the launch directory doesn't roam even when your shell does.
>
> **Should <AGENT_NAME> bill a different Claude account than your `/login`?** Most people skip this. If you do, follow [Billing per agent](https://agentlayer.one/docs/run/billing): the token goes in `<HOME_DIR>/.state/secrets/.env.claude.json`, and from then on you start <AGENT_NAME> with `agent` instead of `claude`. A terminal button or shortcut that runs `claude` needs the same change; left as it is, it starts <AGENT_NAME> on your `/login` account.
>
> **Optional pin — only if you run exactly one home.** If you also want sessions started *outside* any home (a bare repo) to route here, add this to your **user-level** settings at `~/.claude/settings.json` under `env`:
>
> ```json
> { "env": { "AGENT_HOME": "<HOME_DIR>" } }
> ```
>
> **Do not set this if you have, or might later have, more than one agent home on this machine** (a work agent and a personal one, or another agent plugin's home). It's machine-wide and it wins outright over launch-directory resolution, so it captures *every* session for one home and makes the others unreachable. With multiple homes, isolation comes from where you launch, and the pin actively breaks it. Same rule for any other `AGENT_*` var in user-level settings: one value, every home. Per-home config belongs in `<HOME>/.claude/settings.local.json` under the neutral `AGENT_*` names. (Whatever you choose is visible on the dashboard's System → Environment page, with a tooltip explaining it.)
>
> **Under Codex** (`AGENT_HARNESS=codex`), leave out the three paragraphs above about `claude`, billing and the pin, and everything below up to the welcome, and print this instead. Leave the rows `Plugin reg`, `Status line` and `Training` out of the status block too: they are Claude Code's.
>
> > **Start a fresh session.** `/quit`, then:
> >
> > ```bash
> > cd <HOME_DIR> && codex
> > ```
> >
> > Always start <AGENT_NAME> from that folder. You already trusted it and its hooks. If Codex lists hooks to review again, check that each runs `src/cli.ts` from `<plugin root>`, and trust them: until then <AGENT_NAME> starts without its memory and saves nothing. Skills start with `$agentlayer:`, as in `$agentlayer:briefing`.
>
> **Then relaunch.** The plugin registration in `.claude/settings.local.json` only takes effect on a fresh session. Exit now (`/exit` or Ctrl+D) and relaunch:
>
> ```bash
> cd <HOME_DIR>
> claude
> ```
>
> **Running Codex from this home?** Relaunch with `codex` instead, trust the folder when asked (that is what lets Codex read the home's `.codex/config.toml`, where the agent's MCP server is registered), run `/hooks`, and trust the agent entries (the ones whose command runs `src/cli.ts`: `session-start`, `session-capture` three times, `guard`). Until then, Codex starts without the agent's context and captures nothing. Skills are invoked with `$agentlayer:<name>` there (`$agentlayer:briefing`, `$agentlayer:sync`); the plugin itself installs with `codex plugin marketplace add <PLUGIN_DIR>` then `codex plugin add agentlayer@agentlayer-dev`.
>
> **Watch for a marketplace trust prompt.** On first relaunch, Claude Code asks "this project wants to register a marketplace and enable a plugin — trust it?" **Accept it.** If you dismiss/miss the prompt, the plugin won't load and the SessionStart banner won't appear — recover by running:
>
> ```
> /plugin marketplace add <MARKETPLACE_SOURCE>
> /plugin install agentlayer@<MARKETPLACE>
> ```
>
> (Fill both in before printing. `<MARKETPLACE>` is the name Step 7 wrote in `enabledPlugins`. `<MARKETPLACE_SOURCE>` is the plugin root for a clone, or the repository the marketplace came from: `AgentLayer1/agentlayer-agent-marketplace` for `agentlayer`.)
>
> **Your first session opens with a welcome.** Say hi and <AGENT_NAME> suggests where to start, beginning with your roadmap.
>
> `/agentlayer:dashboard` opens the Agent OS dashboard, your whole setup on one page. Everything <AGENT_NAME> knows is plain markdown in `<HOME_DIR>`, so any markdown editor opens it.
