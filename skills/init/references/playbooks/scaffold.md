# Write the scaffold (Step 7)

## Step 7 — Write the scaffold

Create the directory tree:

```bash
# Resolve knowledge + projects + reports paths from Step 5c. Default = under $HOME_DIR.
KNOWLEDGE_ROOT="${AGENT_KNOWLEDGE:-$HOME_DIR/knowledge}"
PROJECTS_ROOT="${AGENT_PROJECTS:-$HOME_DIR/projects}"
REPORTS_ROOT="${AGENT_REPORTS:-$HOME_DIR/reports}"

mkdir -p "$HOME_DIR"/.state/{ledger,logs} "$HOME_DIR"/{assets,scripts}
mkdir -p "$KNOWLEDGE_ROOT"/{user/assets,concepts,memory,raw/{sessions,user,inbox,archive/inbox}}
mkdir -p "$PROJECTS_ROOT" "$REPORTS_ROOT"
```

**Record the template baseline.** Write `$HOME_DIR/.state/version.json` stamping the plugin version this home was scaffolded from, and the plugin that owns it: `.state` is a name every agent shares, so the runtime only treats it as this agent's home once `plugin` names this plugin. This is the anchor the SessionStart banner + dashboard use to detect pending HOME migrations, and the "from" point `/agentlayer:upgrade` reconciles from. A fresh home equals the installed version, so it starts `current` (never falsely flagged). **Skip the write if the file already exists** (a re-init must not reset an upgrade-tracked baseline).

```bash
VERSION_FILE="$HOME_DIR/.state/version.json"
if [ ! -f "$VERSION_FILE" ]; then
  PLUGIN_VERSION=$(grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' "<plugin root>/.claude-plugin/plugin.json" | head -1 | sed 's/.*"\([^"]*\)"$/\1/')
  PLUGIN_NAME=$(grep -o '"name"[[:space:]]*:[[:space:]]*"[^"]*"' "<plugin root>/.claude-plugin/plugin.json" | head -1 | sed 's/.*"\([^"]*\)"$/\1/')
  TODAY=$(date +%Y-%m-%d)
  printf '{\n  "plugin": "%s",\n  "templateVersion": "%s",\n  "initializedAt": "%s",\n  "history": []\n}\n' "$PLUGIN_NAME" "$PLUGIN_VERSION" "$TODAY" > "$VERSION_FILE"
  cp -R "<plugin root>/templates" "$HOME_DIR/.state/template-base"
  printf '{\n  "layout": 2\n}\n' > "$HOME_DIR/.state/ledger/layout.json"
fi
```

The `template-base` copy is what the next upgrade merges against: it tells a line the operator wrote from the template's own wording.

The same branch marks the state layout. `.state/` keeps durable records in `ledger/`, rebuildable files in `cache/` and running state in `live/`; `ledger/layout.json` says the home is on that layout, so an upgrade never moves it again. Only a fresh home gets it: re-running init on an older home must leave its layout to the upgrade that moves it.

**Queue the first-session welcome.** Init can't ask what to do first, because the operator relaunches before anything runs. So it leaves a flag the SessionStart hook reads: while `welcome` is `pending`, the first session opens by asking where to start, the roadmap first ([welcome](../welcome.md)), and clears the flag once answered. **Skip the write if the file already exists**, so a re-init of a running home never re-welcomes.

```bash
CADENCE_FILE="$HOME_DIR/.state/cadence.json"
[ -f "$CADENCE_FILE" ] || printf '{\n  "welcome": "pending"\n}\n' > "$CADENCE_FILE"
```

Note: do **not** create `.claude/skills/` here. It's only for skills the operator adds.

Copy the agent's avatar into `assets/`, the home's media folder, where `IDENTITY.md` links it.

**Default name** — ship the bundled Oppi avatar:

```bash
cp "<plugin root>/assets/oppi-avatar.png" "$HOME_DIR/assets/oppi-avatar.png"
```

`AGENT_AVATAR=assets/oppi-avatar.png`.

**Renamed agent with an avatar staged in Step 1b** — copy the operator's file to a
name-matching destination (lowercase the name, keep the source extension), e.g.
`assets/vega-avatar.png`, and set `AGENT_AVATAR` to that home-relative path.
Don't ship Oppi's face under someone else's name.

**Renamed agent, no avatar** — copy nothing and leave `AGENT_AVATAR` empty; Step 3
already dropped the two image lines from `IDENTITY.md`.

If a user avatar was staged in Step 5b (`<user-avatar>` path resolved to a local file), also:

```bash
cp "<user-avatar>" "$KNOWLEDGE_ROOT/user/assets/avatar.<ext>"
```

(extension preserved from the source). The staged `knowledge/user/profile.md` should then reference that path in its frontmatter or top-of-body.

Write the three identity files (filenames unique to an agent home, so they won't collide with anything pre-existing):

- `$HOME_DIR/SOUL.md` ← staged content from Step 2
- `$HOME_DIR/IDENTITY.md` ← staged content from Step 3
- `$HOME_DIR/USER.md` ← rendered from Steps 4 + 4b + 6 (template below)

Write the operating manual and the Claude Code bridge. The manual is `AGENTS.md` at the home root: harness-neutral, read natively by every AGENTS.md-aware CLI. Claude Code does not read `AGENTS.md`, so `.claude/CLAUDE.md` bridges it — `@-imports` for the manual, the identity stack and the indexes, plus the few rules that apply only under Claude Code. **Collision-aware**: if `$HOME_DIR/AGENTS.md` already exists and is a project's own file (plugin installed into a repo that has one), append the manual below it rather than overwriting; a pre-existing `.claude/CLAUDE.md` likewise gets the bridge appended. A pre-existing root `CLAUDE.md` is **not** a collision — it stays the project's own file, and Claude Code loads it alongside the bridge. (An `AGENTS.md` that is already this agent's manual — a re-run the operator approved in Step 0 — is overwritten, not appended to; a project's text above it stays.)

Under Codex, leave out the three `.claude/` parts of this block (its `mkdir`, `render_bridge`, and the last `if`), which its shell can't write: `setup_answers` writes the bridge in the settings step.

```bash
mkdir -p "$HOME_DIR/.claude"
if grep -q '^## Memory Routing' "$HOME_DIR/AGENTS.md" 2>/dev/null; then
  COLLISION="no"    # our own manual from an earlier init — Step 0 approved overwriting it
elif [ -f "$HOME_DIR/AGENTS.md" ]; then
  COLLISION="yes"   # a project's own AGENTS.md — the manual joins it
else
  COLLISION="no"
fi

# Substitute placeholders: the manual's paths reflect the chosen KNOWLEDGE_ROOT /
# PROJECTS_ROOT (may differ from the defaults if the user picked "Specify" in Step 5c;
# relative when under HOME_DIR, absolute otherwise), and {{PLATFORM}} records the OS
# detected in Step 0. The bridge sits one level down in .claude/, so it imports a
# relative root with a leading ../ and an absolute root as-is.
relpath() {
  case "$1" in
    "$HOME_DIR") echo "." ;;
    "$HOME_DIR"/*) echo "${1#$HOME_DIR/}" ;;
    *) echo "$1" ;;
  esac
}
importpath() {
  case "$1" in
    /*|[A-Za-z]:*) echo "$1" ;;
    .) echo ".." ;;
    *) echo "../$1" ;;
  esac
}
KNOWLEDGE_REL="$(relpath "$KNOWLEDGE_ROOT")"
PROJECTS_REL="$(relpath "$PROJECTS_ROOT")"
KNOWLEDGE_IMPORT="$(importpath "$KNOWLEDGE_REL")"
PROJECTS_IMPORT="$(importpath "$PROJECTS_REL")"
AGENT_NAME="<the name staged in Step 1b — literal, e.g. Oppi>"
# {{SHELL}} fills the Toolchain "Shell:" line per OS. On Windows, Claude Code's Bash tool runs under
# Git Bash (POSIX), not PowerShell, so the agent's commands assume bash everywhere.
case "$AGENT_PLATFORM" in
  macos)   SHELL_NOTE='zsh, Homebrew at `/opt/homebrew`' ;;
  windows) SHELL_NOTE='Git Bash (the POSIX shell Claude Code uses for its Bash tool on Windows)' ;;
  wsl)     SHELL_NOTE='bash (WSL2)' ;;
  *)       SHELL_NOTE='bash' ;;
esac
render_manual() {
  sed \
    -e "s|{{KNOWLEDGE_REL}}|${KNOWLEDGE_REL}|g" \
    -e "s|{{PROJECTS_REL}}|${PROJECTS_REL}|g" \
    -e "s|{{PLATFORM}}|${PLATFORM_LABEL}|g" \
    -e "s|{{SHELL}}|${SHELL_NOTE}|g" \
    -e "s|{{AGENT_NAME}}|${AGENT_NAME}|g" \
    "<plugin root>/templates/AGENTS.md"
}
render_bridge() {
  sed \
    -e "s|{{KNOWLEDGE_IMPORT}}|${KNOWLEDGE_IMPORT}|g" \
    -e "s|{{PROJECTS_IMPORT}}|${PROJECTS_IMPORT}|g" \
    -e "s|{{AGENT_NAME}}|${AGENT_NAME}|g" \
    "<plugin root>/templates/CLAUDE.md"
}
if [ "$COLLISION" = "yes" ]; then
  printf '\n\n' >> "$HOME_DIR/AGENTS.md"
  render_manual >> "$HOME_DIR/AGENTS.md"
elif [ -f "$HOME_DIR/AGENTS.md" ]; then
  # A re-run. This sentence sits two lines under the manual's title in every version, and a project's own title can read
  # like ours, so it marks where the manual starts. What's above is the project's text, kept by the init that joined them.
  INTRO="$(grep -n "^This is .*'s operating manual, loaded from the agent home" "$HOME_DIR/AGENTS.md" | sed -n '1s/:.*//p')"
  if [ "${INTRO:-0}" -ge 3 ]; then
    MANUAL="$(sed "$((INTRO - 2)),\$d" "$HOME_DIR/AGENTS.md"; render_manual)"
    printf '%s\n' "$MANUAL" > "$HOME_DIR/AGENTS.md"
  else
    echo "AGENTS.md left as it is: can't tell where its manual starts. The upgrade skill reconciles it."
  fi
else
  render_manual > "$HOME_DIR/AGENTS.md"
fi
# Substring greps on purpose: a CRLF home would defeat whole-line (-x) matching.
if grep -qF '@../AGENTS.md' "$HOME_DIR/.claude/CLAUDE.md" 2>/dev/null; then
  : # already bridged (re-run) — leave it; upgrade reconciles the bridge against its template
elif [ -f "$HOME_DIR/.claude/CLAUDE.md" ]; then
  printf '\n\n' >> "$HOME_DIR/.claude/CLAUDE.md"
  render_bridge >> "$HOME_DIR/.claude/CLAUDE.md"
else
  render_bridge > "$HOME_DIR/.claude/CLAUDE.md"
fi
```

- `$HOME_DIR/AGENTS.md` ← `templates/AGENTS.md`, placeholder-substituted so every path in the manual points at the active `KNOWLEDGE_ROOT` / `PROJECTS_ROOT`
- `$HOME_DIR/.claude/CLAUDE.md` ← `templates/CLAUDE.md`, placeholder-substituted so its `@-imports` resolve from inside `.claude/`

**Gate: no placeholder may survive into the home.** `AGENTS.md` and `.claude/CLAUDE.md` are
substituted by the `sed` above, but `SOUL.md`, `IDENTITY.md` and `USER.md` are staged by you
and written with `Write`, so nothing mechanical guarantees you resolved their placeholders.
Check, right after the five files land:

```bash
grep -l '{{' "$HOME_DIR"/{SOUL,IDENTITY,USER,AGENTS}.md "$HOME_DIR/.claude/CLAUDE.md" 2>/dev/null
```

One pattern covers all five because every placeholder written into the home uses
`{{TOKEN}}` — the bundled `templates/*.md` and the `USER.md` body written inline in this
skill alike. Keep it that way: `<TOKEN>` is this skill's convention for values *you*
fill in while following instructions, and it must never reach a file in the home, or the
SessionStart backstop that re-checks this every session will not see it either.

Any file listed still has an unresolved placeholder. Fix it before continuing — an
unsubstituted `{{AGENT_NAME}}` sits in the agent's own identity files and is read into
context every session from then on.

If `COLLISION="yes"`, note this for the Step 9 status block so the user knows the manual was appended below their existing `AGENTS.md`. Their instructions and the agent's coexist in one file that every harness reads, and the `.claude/CLAUDE.md` bridge still pulls in the identity stack for Claude Code.

Then write the two settings files: follow [settings](settings.md), and come back here for `USER.md`. Its one `run_upgrade` call with `{ baseline: true }` also writes the `.gitignore`, so the home dir is safe to track in git out of the box (`.claude/settings.local.json` holds local config, `.state/*` ignores the secrets dir + runtime tokens + logs + caches while **tracking the `knowledge.json` compile cursor, the `version.json` template baseline, the `cadence.json` and `review.json` watermarks, and the `ledger/` (without its `*.lock` files)**, `reports/captures/` keeps binary captures out of history). The first two must be gitignored or the user will leak secrets (`.state/secrets/` lives under `.state/*`) / churn on every agent run; the rest keep the working tree clean.

Records inside `.state/` must survive a clone or restore, so we un-ignore them while keeping the rest (tokens, logs, caches, live state) ignored. The two that matter most: the compile cursor (`.state/knowledge.json`) is the *only* record of what's been ingested — rolled back (iCloud, restore, fresh clone), the next blind compile re-ingests everything and corrupts memory; the template baseline (`.state/version.json`) records which plugin version this home's scaffolded files are reconciled to — lost, upgrade-tracking resets to onboarding and the "you're behind" signal breaks.

With no `.gitignore` it copies the template. Over an existing one it appends each template rule the home lacks under `# agentlayer`, places every `!` negation after the rule it carves out of (git can't re-include a file whose parent dir is ignored), and rewrites a bare `.state/` in place to the template's `.state/*`. The operator's other lines are never removed or reordered. The same run records this plugin in `.state/version.json` (`plugin`), which is how the runtime tells this agent's data dir from a sibling's. Every upgrade makes the same call, so a home that drifts converges.

USER.md template:

```markdown
# About {{NAME}}

{{AVATAR_LINE}}

{{AGENT_NAME}} reads this every session (it is part of the identity stack loaded at session start). The headline of who I am and how I want {{AGENT_NAME}} to work with me.

## Identity

- **Name:** {{NAME}}
- **Home timezone:** {{TIMEZONE}}
- **Current timezone:** read it from the session context's `## Today` line; it follows the machine clock, so it tracks travel. When that line flags traveling, use the current zone for "now" and scheduling, and keep home-anchored deadlines in the home zone. Check `knowledge/memory/index.md` for a travel thread.
- Communication and writing style live in [SOUL.md](SOUL.md); workflow and engineering standards live in [AGENTS.md](AGENTS.md). Deeper tastes and values: [preferences](knowledge/user/preferences.md).

## How to Talk to Me

{{COMMUNICATION_STYLE_PARAGRAPH}}

_(Examples to pick from or replace: "Direct and technical, no preamble." / "Plain English, walk me through it." / "Bullet-point summaries first, details on request." / "I push back — expect me to challenge your first answer.")_

## Hard Rules

{{VALUES_OR_PLACEHOLDER}}

_(Anything {{AGENT_NAME}} should respect about your personal values, ethics, taboos, or hard preferences. Optional — leave empty if not applicable.)_

## Where Things Live

- **Primary codebase:** `{{AGENT_CODE_PATH}}` (also exposed as `$AGENT_CODE_PATH` for shell/MCP use)

## Deeper

These files hold my evolving long-form knowledge. {{AGENT_NAME}} reads them on demand and updates them on compile.

- [Profile](knowledge/user/profile.md)
- [Skills](knowledge/user/skills.md)
- [Preferences](knowledge/user/preferences.md) — personal tastes: how you like output, values, tools, lifestyle
- [Career](knowledge/user/career.md)
- [Interests](knowledge/user/interests.md)
```

If Step 4b returned `skip`, omit the `## Where Things Live` section entirely — it's a personal agent and many operators have no primary codebase, so an empty placeholder is just noise. The operator can add it later by setting `env.AGENT_CODE_PATH` and re-running compile.

`{{AVATAR_LINE}}` rendering:
- If Step 5b staged a user avatar at `<KNOWLEDGE_ROOT>/user/assets/avatar.<ext>` → render `![Avatar](knowledge/user/assets/avatar.<ext>)` (path relative to `<HOME_DIR>`, where USER.md lives).
- If Step 5b was skipped → omit the line entirely (no empty placeholder).

**Write the five `knowledge/user/<facet>.md` files — preservation-aware.** For each of `profile.md`, `skills.md`, `preferences.md`, `career.md`, `interests.md`:

1. **File missing OR currently the empty-with-frontmatter stub** (frontmatter block only, no body content beyond whitespace): write the staged content.
   - If Step 5 ran with URLs and synthesised content for this facet → write the synthesised version.
   - For `preferences.md` specifically, even without Step 5 URLs, write the **shipped skeleton** below (not an empty stub).
   - Otherwise → write the empty-with-frontmatter stub.
2. **File exists with body content AND Step 5 did NOT synthesise content for this facet**: skip the write entirely. Operator-curated content is preserved — this includes any edits the operator made to the shipped `preferences.md` skeleton.
3. **File exists with body content AND Step 5 DID synthesise content for this facet**: `AskUserQuestion`:

   > `knowledge/user/<facet>.md` already has content. The URLs you pasted in Step 5 synthesised a fresh version. How should the agent handle this?
   >
   > - Keep existing (recommended) — discard the synthesised version, your file stays as-is
   > - Overwrite — replace with the synthesised version (existing content lost)
   > - Merge — append synthesised facts under a `## Synthesised from URLs (<DATE>)` heading at the bottom, leaving existing content untouched

   Default: Keep existing. Apply the operator's choice per-facet.

"Empty-with-frontmatter stub" = the file's body (post-frontmatter) is empty or whitespace-only. Treat any non-whitespace body content — bullets, paragraphs, headings — as operator content worth preserving.

**`profile.md` always carries `## Signal Topics`.** The staged `profile.md` content — whether synthesised from Step 5 URLs or the empty stub — must end with a `## Signal Topics` section built from Step 6b, with the descriptive lead the morning brief looks for:

```markdown
## Signal Topics

News/research topics to track for briefings and signals. Used by the morning brief and any task that needs topical web search.

- <topic from Step 6b>
- <topic from Step 6b>
- …
```

This section is what powers the news clusters in every morning brief, so it must exist from day one even when Step 5 was skipped. **Bounded preservation exception:** if `profile.md` already has body content (case 2/3 above) but has **no** `## Signal Topics` heading, append this section to the end — additive only, never replacing existing content. If it already has one, leave it untouched (the operator or a prior compile owns it).

**Why `preferences.md` ships with a skeleton**: it holds the operator's own tastes (how they like output, what they value, the tools they live in), not working rules. How the agent works already lives in `AGENTS.md` and `SOUL.md`, and a working rule the operator states later goes to the feedback log, compiles into `## Learnings`, and graduates into the manual through self-review. The file is read on demand, never loaded every session. On re-run, edits are preserved by the body-content guard above.

Shipped `preferences.md` skeleton:

````markdown
---
title: Preferences
created: <YYYY-MM-DD>
updated: <YYYY-MM-DD>
---

# Preferences

> Your own tastes: how you like output, what you value, the tools you live in. How the agent works lives in `AGENTS.md` and `SOUL.md`; a working rule you state goes to the feedback log, not here. Edit freely and delete what doesn't fit.

## Output

- _(Tables or prose? Short or deep? Diagrams? Sources linked?)_

## Values

- _(What should the agent weigh when trading things off: privacy, family, cost, time?)_

## Tools and environment

- _(Apps, editors, note systems, and hardware you prefer.)_

## Hard No

_(Add anything the agent should never do — sensitive content, off-limits topics, vendor lock-ins, etc. Leave empty if no hard rules apply.)_

- _(empty)_
````

If Step 5 URL synthesis surfaced anything that fills or contradicts this skeleton (e.g., the user's blog reveals they prefer step-by-step walkthroughs over terse answers), append a `## Synthesized from URLs` section below the defaults rather than overwriting it — let the user resolve the conflict later.

**Write `knowledge/index.md` — preservation-aware.** Operators add catalog bullets over time (linking to concepts they've authored manually).

- File missing → write the scaffold below.
- File exists with any non-whitespace body content → skip the write entirely.

Scaffold:

```markdown
---
title: Knowledge — Master Index
created: <YYYY-MM-DD>
updated: <YYYY-MM-DD>
---

# Knowledge

Master catalog of the agent's compiled knowledge. The agent keeps this current via `/agentlayer:knowledge-compile`.

## User (<NAME>)

Long-form, evolving knowledge about the operator. Five facets, each updated as compile reveals durable facts.

- [[user/profile]] — bio, identity, family, faith, location, languages, calling hours
- [[user/skills]] — technical stack and domain expertise
- [[user/preferences]] — communication style, workflow rules, coding style, ethical guardrails
- [[user/career]] — work history, employers, roles, equity grants, education, certifications
- [[user/interests]] — vision projects, startup ideas, signal topics

## Concepts (cross-cutting patterns)

Cross-cutting patterns spanning ≥2 projects. Synthesized insights, not project summaries. The ones seeded below describe the system itself and how to hand it work; new concepts land here as `concepts/<slug>.md` after `/agentlayer:knowledge-compile` runs.

- [[concepts/karpathy-wiki]] — LLM-maintained knowledge base architecture (the pattern behind this whole system)
- [[concepts/markdown-native-task-management]] — File-per-task with YAML frontmatter, any editor as the UI, programmatic enforcement
- [[concepts/self-evolution-loop]] — Feedback-driven prompt improvement: capture → compile → learnings → optional approved diffs
- [[concepts/audit-premise-decay]] — Inherited audits, thresholds, and metrics drift; verify the premise (not just the recommendations) before executing
- [[concepts/agent-responsibilities]] — Hand the agent ongoing outcomes, not one-off prompts: one written agreement per responsibility (ROCKETS)

## Memory

- [[memory/index]] — hot context loaded every session: daily-memory manifest, active threads, recent decisions, pending items, key context, learnings

## Reports (transient skill outputs — 3rd-degree context)

- [reports/index](../reports/index.md) — dated audit trail of all skill outputs (briefings, plans, etc.). Read-only network of links; not absorbed into memory or concepts. Promote anything durable into `raw/inbox/` (via the `capture` tool or a direct drop) and compile. File is auto-created by `report_write` on the first reporting-skill call.

## Projects

Operational work units. Each has its own README, tasks/, and tracker. Project READMEs live outside the wiki and use markdown links (not wikilinks).

Cross-project task dashboard: [projects/TASKS.md](../projects/TASKS.md).

## Raw (inputs to compile)

- `raw/sessions/YYYY-MM-DD.md` — auto-captured session transcripts (single file per day, no suffixes)
- `raw/user/feedback.md` — append-only correction + reaction log; compiled into [[memory/index]] `## Learnings`
- `raw/inbox/` — drop any input here (or use the `capture` tool) for compile to distill into concepts
- `raw/archive/inbox/` — compiled inbox items land here post-archive
```

Substitute `<NAME>` with the operator's name from Step 4 and `<YYYY-MM-DD>` with today's date. The Reports link points at a path that doesn't exist until `report_write` runs once; the file materialises on first use.

**Write Step 5d's staged files.** Each project's `README.md` and `tasks/`, `concepts/company-profile.md` and `concepts/roadmap-draft.md`, skipping any path that already exists. Add each concept's bullet under `## Concepts` in `knowledge/index.md` when it isn't there yet, including in an index this step left alone: one appended line is not a rewrite. The `## Projects` table needs no edit; the first compile regenerates it from `projects/`.

**Write `knowledge/memory/index.md` — strict preservation.** This is the highest-stakes file in the tree — months of `/agentlayer:knowledge-compile` output (Active Threads, Recent Decisions, Learnings) live here.

- File missing OR file body is empty/whitespace-only → write the master-index scaffold below.
- File exists with any non-whitespace body content → **never overwrite**. Skip the write entirely, no prompt. The Step 0 prompt already committed to preserving this; honour it unconditionally.

Scaffold (substitute `<YYYY-MM-DD>` with today's date; the section order is the one compile keeps, and compile's gap pass adds `## Open Questions` itself):

```markdown
---
title: Memory — Hot Context
created: <YYYY-MM-DD>
updated: <YYYY-MM-DD>
---

# Memory

Living summary of what's active, recent, and important. Loaded every session.

## Active Threads

_(empty — `/agentlayer:knowledge-compile` populates this from session transcripts)_

## Recent Decisions

_(empty — load-bearing decisions land here, dated and one line each)_

## Pending

_(empty — items still waiting on someone, one line each)_

## Key Context

_(empty — stable facts every session needs)_

## Learnings

_Synthesised from [raw/user/feedback.md](../raw/user/feedback.md). Source of truth for feedback-driven self-correction._

_(empty — populated on compile from feedback corrections)_

## Daily Memory

_(empty — compile lists each `memory/YYYY-MM-DD.md` here, most recent first)_
```

For `projects/TASKS.md`, write this scaffold — the task-list sections render automatically when the `dashboard` tool first runs (which the auto-rebuild on the user's first task creation will trigger):

```markdown
> Tasks hub — auto-generated by the agent from task frontmatter on every mutation. Do not edit this file directly: tasks change via the task tools, goals via the goals skill.

<!-- GOALS:START -->
## Daily Goals

_No daily goals set yet — run `goals day` to set today's._

## Weekly Goals

_No weekly goals set yet — run `goals week` to set them._

## Monthly Goals

_No monthly goals set yet — run `goals month`._

## Yearly Goals

_No yearly goals set yet — run `goals year` to plan the year by quarters._
<!-- GOALS:END -->
```

After scaffolding, call `mcp__plugin_agentlayer_agent__dashboard` once so the file has its (empty) Priorities, Blocked, Overdue and Open by Project sections rendered from day one — no scaffold drift (this also writes the first `dashboard.html`).

**Seed concept articles — preservation-aware.** The bundled concepts describe the system itself (the wiki pattern, the task system, the feedback loop, the audit-premise-decay heuristic) and how to hand it ongoing work (agent responsibilities). Seeding them means a freshly-initialised home has working `[[concepts/*]]` wikilinks from day one instead of broken refs, and the operator can read them to understand the architecture they just installed.

```bash
TODAY="$(date +%Y-%m-%d)"
for src in "<plugin root>"/templates/knowledge/concepts/*.md; do
  [ -f "$src" ] || continue
  dest="$KNOWLEDGE_ROOT/concepts/$(basename "$src")"
  if [ -f "$dest" ]; then
    continue   # operator already has it — never overwrite
  fi
  sed "s/{{INIT_DATE}}/${TODAY}/g" "$src" > "$dest"
done
```

Idempotent by file: any existing concept file is preserved (the `[ -f ]` check passes for empty files too — operators who want a seed permanently gone can `: > path/to/concept.md` to leave a 0-byte placeholder, rather than `rm`-ing it and getting it re-seeded on re-init).

**Seed coding rules — preservation-aware.** The plugin bundles path-scoped coding rules under `templates/rules/*.md` (`typescript.md`, `swift.md`). Claude Code auto-loads any `.claude/rules/*.md` whose `paths:` frontmatter matches the file being edited, so seeding them gives the home sane language defaults from day one. The operator can edit or delete any of them. Under Codex `setup_answers` has already written them, so skip this block.

```bash
mkdir -p "$HOME_DIR/.claude/rules"
for name in typescript swift; do
  src="<plugin root>/templates/rules/$name.md"
  [ -f "$src" ] || continue
  dest="$HOME_DIR/.claude/rules/$name.md"
  [ -f "$dest" ] && continue   # operator already has it — never overwrite
  cp "$src" "$dest"
done
```

Idempotent by file, same as the concept seeding above: an existing rule file is never overwritten.

**Seed by name, not by glob.** `templates/rules/` also holds `xcode.md` and `xcode-project.md`, and those belong to the Xcode pack (configure-skills' xcode playbook), which seeds them only when the operator activates it. `xcode.md` in particular carries no `paths:` frontmatter, so it loads into **every** session unconditionally — dropping it into a home that never opens Xcode would spend context on Apple toolchain rules forever. A `*.md` glob here would do exactly that.
