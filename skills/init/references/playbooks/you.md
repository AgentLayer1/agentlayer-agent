# You (Steps 4–6d)

## Step 4 — Your basics (name + home timezone)

Infer defaults first:

```bash
NAME_DEFAULT=$(git config user.name 2>/dev/null || echo "${USER:-friend}")
# Timezone probe is OS-specific. macOS/Linux/WSL symlink /etc/localtime into the
# zoneinfo db, so the IANA name falls right out. Windows has no IANA tz database
# (tzutil returns Windows-style names), so skip the probe and let the user type one.
case "$AGENT_PLATFORM" in
  macos|linux|wsl) TZ_IANA=$(readlink /etc/localtime 2>/dev/null | sed 's|.*/zoneinfo/||') ;;
  *)               TZ_IANA="" ;;
esac
```

`AskUserQuestion` (batched):

> 1. **Your name** — what should <AGENT_NAME> call you? (Default: `<NAME_DEFAULT>`)
> 2. **Your home timezone** — IANA name like `America/New_York`, where you're normally based. (System looks like: `<TZ_IANA>`)

When `TZ_IANA` is blank (Windows, or the probe found nothing), drop the "System looks like" hint and prompt for the IANA name outright with an example, e.g. *"IANA name like `Asia/Kuala_Lumpur` — couldn't auto-detect, so please type yours."*

Stage answers for the USER.md write.

---

## Step 4b — Where your code lives (optional)

If you use the agent for coding or technical work, capturing your **primary codebase** path lets the agent ground code-related tasks against it (bug fixes, reviews, tracing behavior) and surface its recent git activity in every session's context. Skip freely if the agent is purely for writing, research, or planning — the agent works fine with no codebase set.

Best-effort inference — only suggest a default when it's unambiguous (exactly one git repo across the common dev roots), since a generic agent can't know which of many repos is "primary":

```bash
CODE_DEFAULT=""
HITS=()
for root in "$HOME/Developer" "$HOME/Code" "$HOME/code" "$HOME/Projects" "$HOME/projects" "$HOME/src" "$HOME/source" "$HOME/repos" "$HOME/git"; do
  [ -d "$root" ] || continue
  for dir in "$root"/*/; do
    [ -d "${dir}.git" ] && HITS+=("$(cd "$dir" && pwd)")
  done
done
[ "${#HITS[@]}" -eq 1 ] && CODE_DEFAULT="${HITS[0]}"
```

Plain chat (NOT `AskUserQuestion` — the answer is a freeform absolute path):

> **Absolute path to your primary codebase?** Optional — reply `skip` if the agent isn't for coding, or set it later in `<HOME>/.claude/settings.local.json` under `env.AGENT_CODE_PATH`. Inferred default: `<CODE_DEFAULT>` (blank if nothing obvious found).

Parse the user's next message:

- `skip` (case-insensitive) → stage `AGENT_CODE_PATH=""` and continue.
- Otherwise → verify the path exists (`test -d "$ANSWER"`). If it doesn't, warn and re-ask once.

Stage the resolved absolute path for two writes in Step 7:

1. USER.md → "Where Things Live → Primary codebase" entry.
2. `.claude/settings.local.json` → `env.AGENT_CODE_PATH`, with `env.AGENT_GIT_REPOS` derived from it (that repo and the ones beside it) so the codebase's recent git activity shows up in session context from day one.

---

## Step 5 — Optional: paste any URLs about yourself

Freeform multi-URL input. **Do NOT use `AskUserQuestion` here** — its `Other` text field has a fixed placeholder ("Type something") and adding a redundant "Provide URLs" option just to point at it produces a confusing UI. Ask in plain chat instead.

Emit this as a regular assistant message and wait for the user's next turn:

> **Optional — paste any URLs about you** (newline- or space-separated). Examples: personal site/blog, LinkedIn, GitHub, X/Mastodon, podcast page, talks. The agent fetches each, synthesises durable facts into `knowledge/user/*.md`, and cites the source URL inline. (LinkedIn and X block bots — for those the agent asks for a quick export instead of fetching.)
>
> Reply with the URLs, or say `skip` to continue with empty stubs.

Parse the user's next message: split on whitespace + newlines, keep tokens that look like URLs (start with `http://`, `https://`, or a bare domain like `github.com/...`). If the message is `skip` (case-insensitive) or contains no URLs, jump to Step 6.

If blank → skip to Step 6.

Otherwise, parse URLs (split on whitespace + newlines, filter to anything that looks like a URL), then partition them:

**Authwalled domains — never fetch.** `linkedin.com`, `x.com`/`twitter.com`, `facebook.com`, `instagram.com` serve a login wall or bot-block to anonymous requests, so a fetch is a guaranteed error — don't attempt it. If any pasted URL matches, ask for an export instead (plain chat, one message covering all matches):

> **LinkedIn/X block automated reads** — but your own export is richer data anyway.
> - LinkedIn: open your profile → **More → Save to PDF**. You'll drop it into your documents folder in a moment (Step 5d), where <AGENT_NAME> reads it.
> - Other authwalled sites: paste the relevant text directly.
>
> Reply with the text, or `skip` to drop those URLs.

Take any pasted text and synthesise it through the same facet routing below, citing the original profile URL as the source. The LinkedIn PDF is read at Step 5d, which asks for it whether or not a LinkedIn URL was pasted here. On `skip`, note it in the log and continue.

For every remaining URL, `WebFetch` and synthesise into staged content:

- Bio / about / personal site → `profile.md` (bio, location, work focus) + `interests.md` (topics they write about) + light tone hints → `preferences.md`
- Professional / LinkedIn-style → `career.md` (roles, companies, dates) + `skills.md`
- Code host (GitHub, GitLab, etc.) → augment `skills.md` (languages, repos) + `interests.md` (project themes)
- Social / posts → light tone signal only into `preferences.md`. No post-content extraction.

Sort URLs by their inferred type — the agent decides which facet each lands in based on content, not the order the user pasted them.

**Rules:**
- Frontmatter: `title`, `sources` (URL list), `created`, `updated` (today)
- Cite inline: `_Source: <URL>_` at end of each fact
- Durable facts only — no transient news items, current events, etc.
- 404 / paywall / fetch error: note it in the log, skip that URL, continue with the rest

**Do not** ask the user to confirm the synthesised content. Stage it and continue — the user can edit any `knowledge/user/*.md` file later, or re-run `/agentlayer:knowledge-compile` to regenerate.

---

## Step 5b — Optional: your avatar

Plain chat (NOT `AskUserQuestion`, since the answer is freeform):

> **Optional — paste a path or URL for your avatar.** If you give a local path, the agent copies it to `<HOME>/knowledge/user/assets/avatar.<ext>`. If you give a URL, the agent downloads it the same place. Either way, the agent adds an `Avatar:` field to your staged `knowledge/user/profile.md` pointing at the local copy. Reply with the path/URL or `skip`.

Parse the next user message:
- `skip` (case-insensitive) → no-op, jump to Step 5c.
- Looks like a local file path → `cp` to `<HOME>/knowledge/user/assets/avatar.<ext>` (`mkdir -p` first; preserve original extension).
- Looks like an HTTP(S) URL → `curl -fsSL` to the same destination, infer extension from response Content-Type or URL suffix.

Stage `Avatar: knowledge/user/assets/avatar.<ext>` into the eventual `knowledge/user/profile.md` frontmatter or top-of-body. Don't fail the whole init if the download/copy fails — log it and continue with no avatar.

---

## Step 5c — Where the brain's folders live

A first setup keeps `knowledge/`, `projects/` and `reports/` inside the home, and asks nothing: leave all three unset and go to Step 5d. Only when the operator brings up another place for them, and only under Claude Code, follow the rest of this step. Under another host, say they can be moved once the agent is running, and carry on with them inside.

`AskUserQuestion`:

> **Where should `knowledge/`, `projects/`, and `reports/` live?** Default keeps them inside your agent home. Override if you want to:
> - sync via a cloud-synced folder (`<CLOUD_EXAMPLE>` — a path outside the home)
> - keep them in a separate git repo
> - share `projects/` across multiple agent homes
>
> - Default: inside `<HOME>` (recommended)
> - Specify custom paths

Fill `<CLOUD_EXAMPLE>` from `$AGENT_PLATFORM`: iCloud Drive on `macos`, OneDrive (`~/OneDrive`) on `windows`, OneDrive (via `/mnt/c/Users/<you>/OneDrive`) on `wsl`, Dropbox or Nextcloud on `linux`. Don't suggest iCloud on a Windows/WSL/Linux home.

If the user picks "Specify", ask for three paths (plain chat or follow-up `AskUserQuestion` rounds): `AGENT_KNOWLEDGE`, `AGENT_PROJECTS`, and `AGENT_REPORTS`. Tilde-expand. Validate the paths look reasonable. Stage them for the `env` block of `.claude/settings.local.json` in Step 7.

`AGENT_REPORTS` is where the reporting skills (briefings, radar, roadmap, plans, reviews, helpdesk pulses) write their outputs. Default `$HOME_DIR/reports`. Linked from `knowledge/index.md` via `reports/index.md` as a 3rd-degree context network.

**If any of the three paths is OUTSIDE the agent home directory**, Step 7's `.claude/settings.local.json` write carries its grants. They name folders on this machine, so they never go in the shared `settings.json`. For each outside path, add `Read` and `Edit` rules to `permissions.allow` so the file tools reach it without prompting, and the folder itself to `sandbox.filesystem.allowWrite` so sandboxed Bash can write there:

```json
"permissions": { "allow": ["Read(<RULE_PATH>/**)", "Edit(<RULE_PATH>/**)"] },
"sandbox": { "filesystem": { "allowWrite": ["<PATH>"] } }
```

The two settings read a path differently (verified against the docs and a live probe on Claude Code 2.1.284): a permission rule reads a single leading slash as project-relative, so `<RULE_PATH>` is the absolute path with a second slash in front (`/Users/ada/notes` → `//Users/ada/notes`; a native Windows `C:\Users\ada\notes` → `//c/Users/ada/notes`), while `allowWrite` takes the plain absolute `<PATH>`. `Write(…)` path rules are never consulted, so none is written.

If all three paths are inside `<HOME>`, no extra grants needed (the home dir's `.` is already on the writable list).

---

## Step 5d — Your world: projects, goals, company, documents

The wizard on the AgentLayer site asks these; init asks them too, so a home started without a seed bundle doesn't wake up knowing only a name and a timezone. Every part is optional. When Step 1c staged a seed bundle, skip parts 1–3 (the bundle carries its company profile, roadmap and projects) and ask part 4 only.

Ask in plain chat (not `AskUserQuestion`, the answers are freeform), one message:

> **Tell me about your world** — answer any, skip any:
> 1. **What are you working on right now?** Name the projects, comma-separated.
> 2. **What should land this year?** A few goals, with a rough when if you have one.
> 3. **Is this agent for work?** The company, its website, what it does, and your role.

Parse the reply leniently and stage, without writing yet (Step 7 writes them after the scaffold, never over an existing file at the same path):

- **Projects** → one `<PROJECTS>/<slug>/README.md` and `tasks/` each, using the README template in `<plugin root>/skills/project/references/playbooks/create.md` step 3 (read it; don't restate it here). Naming them here is the operator's go, so skip that skill's confirmation. Derive each slug and prefix the way it says, and fill Current Focus from anything the operator said about the project.
- **Goals** → `<KNOWLEDGE>/concepts/roadmap-draft.md`, a `| When | Milestone |` table, noting that `/agentlayer:roadmap` renders it into `roadmap.html`.
- **Company** → `<KNOWLEDGE>/concepts/company-profile.md`: company, website, what it does, the operator's role. `WebFetch` the website (public pages only, the Step 5 rules) and add what it says about the company, citing the URL.

Both concept files get the permanent-article frontmatter (`title`, `sources`, `created`, `updated`) and a line each under `## Concepts` in `knowledge/index.md`.

Then the documents. `mkdir -p "<KNOWLEDGE>/raw/inbox"` and ask (plain chat):

> 4. **Anything a new hire would read?** Drop files into `<KNOWLEDGE>/raw/inbox/` (in Finder: **Go → Go to Folder**, paste the path):
>    - **Your LinkedIn profile:** on linkedin.com open your profile → **More → Save to PDF**. LinkedIn blocks automated reads, so this PDF is how <AGENT_NAME> gets your career history.
>    - Your résumé or bio, a company profile or pitch deck, one-pagers, an org chart, a glossary.
>    - PDF, Markdown or plain text; export Word, Pages and Google Docs files as PDF first.
>
> Say `done` when they're in, or `skip`.

On `done`, `ls` the inbox and `Read` each file (PDF pages render through poppler; if a PDF read fails with an install hint, relay it and move on). Route what you read:

- **About the operator** (LinkedIn PDF, résumé, bio) → the user facets, with the same routing and rules as Step 5 (`career.md` and `skills.md` for roles and skills, `profile.md` for the bio), citing the file name as the source.
- **About the company** → the staged `company-profile.md`, citing the file.
- **Anything else** → leave it for the first compile.

Leave every file in the inbox either way: the first `/agentlayer:knowledge-compile` absorbs them in full and archives them. Count them for Step 9.

---

## Step 6 — Communication style + values

If Step 5 surfaced a tone signal, use it as a default. Otherwise no default.

`AskUserQuestion`:

> **How do you want the agent to talk to you?**
> - Direct + technical
> - Step-by-step walkthrough
> - Encouraging + simple
> - Custom — describe in one sentence

Stage for the `## How to Talk to Me` section of USER.md.

Optionally `AskUserQuestion`:

> **Any hard preferences / values I should always respect?** (Optional — answer N/A to skip)
> Examples: "no recommending alcohol", "only vegetarian food suggestions", "I work in healthcare — never specific medical actions"

Stage for the `## Hard Rules` section.

---

## Step 6b — Signal topics

These drive the news in your briefings: the briefing skill's morning brief reads `knowledge/user/profile.md` → `## Signal Topics` and runs a web search per topic, so the brief surfaces articles about your interests, projects, industry, and the things you care about, not generic headlines. The whole point is to **recommend** a starter set, not interrogate the user, so do the work first.

**Propose a derived starter list before asking.** Synthesise 5–8 topics from everything you already learned this session:
- The **role** picked in Step 3 (e.g. coding focus → the languages/frameworks/tooling ecosystem; research focus → their fields).
- Facts synthesised from the **URLs** in Step 5 — their industry, stack, employer/domain, side projects, the things they write about.
- Their **locale** (from the Step 4 timezone) — a local tech/business/regulatory cluster where it's relevant.
- Sensible generics for an AI-assistant user: the **AI / model ecosystem** they build on, and a broad tech cluster.

Plain chat (NOT `AskUserQuestion` — this is an open-ended list, and the recommend-then-refine flow matches Steps 5/5b/5c). Emit the proposal as a bullet list and wait for the user's next turn:

> **Signal topics for your briefings.** These are the subjects the agent tracks with web search each morning so your briefing carries news that's actually relevant to you. Based on what you've told me, here's a starter set:
>
> - `<topic 1>`
> - `<topic 2>`
> - … (5–8, each a short phrase, optionally with a parenthetical of sub-terms)
>
> Reply with edits — drop any, add your own (industries, competitors, technologies, regions, causes) — or say `looks good` to take them as-is. Say `skip` for a minimal default.

Parse the next message: if `looks good` → keep the proposal; if edits/additions → apply them; if `skip` → stage a minimal generic default (`AI engineering & the model ecosystem`, `general technology news`). Stage the final list for the `## Signal Topics` section of `knowledge/user/profile.md` in Step 7.

---

## Step 6c — Model

For Codex, the shipped default is **Astra High** (`gpt-6.3-astra`, reasoning effort `high`). Step 7c writes this pair into the home's `.codex/config.toml`, filling each missing key and preserving existing home-level choices. Tell the operator that these home settings take precedence over their global Codex model and effort; they can change either locally. Model and effort are not part of the user-global paste note, except that a user config still set to a past home default (`gpt-6.2-sol`, `gpt-6.1-sol`, `gpt-6-astra`) is shown the line that replaces it.

**Under Codex, stop here:** say which model and effort the home starts with, that they can change either in `.codex/config.toml`, and leave `AGENT_MODEL` unset. The question below is about Claude Code's model, which an operator with only Codex never uses; an upgrade run from Claude Code fills it later.

The agent's project settings pin which Claude model powers this home. `AskUserQuestion`:

> **Which model should the agent run on?**
> - **Opus (Recommended)** — strong judgment for an agent trusted with your knowledge base, and stretches a usage-limited plan further.
> - **Fable** — Anthropic's most capable tier, one step up; spends plan usage faster.

Stage the answer as `AGENT_MODEL` — the literal string `opus` or `fable` — for the settings scaffold in Step 7. If the operator picks "Other" and types a model string, stage that verbatim.

---

## Step 6d — History

Ask the offer from step 2 of `<plugin root>/skills/history/SKILL.md` (read it now), worded
exactly as there. The synced-folder sentence can't be judged yet (the tool that checks runs once
the home exists), so leave it out here; Step 8b says it if it applies. Stage the answer as
`AGENT_HISTORY` (`on` or `off`). Nothing is written until Step 8b.
