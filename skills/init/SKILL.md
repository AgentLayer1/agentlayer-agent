---
name: init
description: Guided first-run onboarding for the agentlayer plugin. Walks through the agent's character (SOUL), role (IDENTITY), your basics (name, timezone), an optional web pull from your blog/site/LinkedIn/etc., your projects, goals, company and documents, and communication style — then scaffolds AGENTS.md (the harness-neutral operating manual), .claude/CLAUDE.md (the Claude Code bridge that @-imports it plus the identity stack), SOUL.md, IDENTITY.md, USER.md, .claude/settings.json, and seeds four system-architecture concept articles into knowledge/concepts/. If an AGENTS.md already exists at the home directory, the agent's manual is appended to it; a pre-existing CLAUDE.md is never touched. Skill packs are configured inline at the end or via /agentlayer:configure-skills any time later. Invoke once after installing the plugin.
disable-model-invocation: true
allowed-tools: Read, Write, Edit, AskUserQuestion, WebFetch, mcp__plugin_agentlayer_agent__packs_status, mcp__plugin_agentlayer_agent__codex_setup, mcp__plugin_agentlayer_agent__home_history, mcp__plugin_agentlayer_agent__run_upgrade, mcp__plugin_agentlayer_agent__history_scan, mcp__plugin_agentlayer_agent__history_import, mcp__plugin_agentlayer_agent__capture, Bash(mkdir *), Bash(cp *), Bash(cat *), Bash(ls *), Bash(find *), Bash(git config *), Bash(readlink *), Bash(uname *), Bash(date *), Bash(echo *), Bash(test *), Bash([ *), Bash(grep *), Bash(printf *), Bash(sed *), Bash(bun *), Bash(unzip -l *)
---

> Operator-invoked only. Run this when the operator named this skill, or when a skill the operator invoked calls for it as a documented step; otherwise stop and ask before doing anything. Claude Code enforces this through the frontmatter above, Codex through `agents/openai.yaml`; this line is the backstop for any host that reads neither.

# Initialize the agent

Guided onboarding. Follow the steps in order — each step's answers become defaults for later ones.

**On "the agent" below.** A new agent is called Oppi until the operator picks a name in
Step 1b. Two different things are named in this file, and they are not treated the same:

- **The agent's display name.** Every prompt, banner, and status line you show the
  operator, and every word you write into `SOUL.md` / `IDENTITY.md` / `USER.md` /
  `AGENTS.md`, uses `<AGENT_NAME>` from Step 1b. Where the prose below says "the agent"
  in a sentence addressed to the operator, use that name. Before Step 1b the name isn't
  known yet, so say "your agent" rather than guessing.
- **The plugin.** `agentlayer`, `/agentlayer:*`, `.state/`. These are the product and its
  namespace, not the persona. They stay exactly as written no matter what the operator picks.

---

> **Plugin root:** `${CLAUDE_PLUGIN_ROOT}`. Claude Code writes the real path there when it loads this file; Codex leaves it unfilled, and there the plugin root is the one the session context names, or, in a session without one, this skill's base directory two levels up (the `<skill>` block's `<path>`). Playbook commands write `<plugin root>`: put this path in its place before running one, since no shell fills it in.

> **Wiring writes.** Every write into the home's wiring (`.claude/`, `.codex/`, `.agents/`, `.mcp.json`) after Step 7 marks the home is a `Write (wiring)`, however a step spells it (`Write`, `Edit`, `cp`, a redirect).

## Steps

Each phase is a playbook in `references/playbooks/`. Read one when the run reaches it, not before, and follow it in order; Steps 8 and 8b are below.

| Steps | Playbook | What happens |
|---|---|---|
| 0–0b | [preflight](references/playbooks/preflight.md) | Where the home is, the OS and host, prerequisites, the re-run guard, host versions |
| 1–3 | [agent](references/playbooks/agent.md) | Banner, the agent's name, a seed bundle, its character (SOUL) and role (IDENTITY) |
| 4–6d | [you](references/playbooks/you.md) | Your name and timezone, codebase, URLs, avatar, storage, your world, style, signal topics, model, history |
| 7 | [scaffold](references/playbooks/scaffold.md) | Every file in the home; it hands over to [settings](references/playbooks/settings.md) for the two settings files midway |
| 7c | [codex](references/playbooks/codex.md) | Codex wiring, when Codex runs here |
| 7d | [antigravity](references/playbooks/antigravity.md) | Antigravity, when `agy` is installed |
| 7e | below | Your history: what an AI app knows about you, and the folders local agents ran in |
| 8–8b | below | Packs and history |
| 9 | [confirmation](references/playbooks/confirmation.md) | The banner, what landed, and the relaunch |

## Step 7e — Your history

The agent shouldn't start from zero when another AI already knows the operator. This runs after Step 7 because its tools need the home Step 7 marks. Both parts are optional; open with one line: *"Have you used another AI? I can bring what it knows about you, so we don't start from scratch."*

1. **An AI app** (ChatGPT, Claude, Gemini, Perplexity, another). Follow `${CLAUDE_PLUGIN_ROOT}/skills/move-in/references/playbooks/web.md` steps 1–3: the apps, the prompt, each reply captured to the inbox. Read what each reply says about the operator into the user facets now, with Step 5's routing and rules, citing the app as the source; the rest waits for the first compile. Mention the deeper pass in one line and move on.
2. **Coding agents on this computer.** Follow `${CLAUDE_PLUGIN_ROOT}/skills/move-in/references/playbooks/local.md` steps 1–3: the scan, the picks with the size warning, the projects question, and the picks saved for later. When the scan finds nothing, say nothing about it. The import itself runs after the relaunch: the welcome offers **Absorb your history**.

Record for Step 9's `<MOVE_IN_ROW>`: the apps captured, and the folders and memory files saved.

## Step 8 — Optional: set up packs

The scaffold is done. Before the final confirmation, offer the optional packs. This is `/agentlayer:configure-skills`'s install branch, run inline so the operator doesn't have to come back for it after the relaunch.

1. **Show and run the install branch.** Open `${CLAUDE_PLUGIN_ROOT}/skills/configure-skills/SKILL.md`, run its Step 0 (the paths every walk uses), call `packs_status` and keep the rows its Step 1 keeps, then follow its Step 2 for the Install branch: the table, the reply, then each picked row's walk. Leave out the Codex and Antigravity rows: Steps 7c and 7d already asked. Offer `skip` (set packs up later with `/agentlayer:configure-skills`) in place of `none`. Honor every skip inside a walk. The walks **never prompt for API key values or connection strings in chat**: they add grants, plant non-secret placeholders and ensure `.state/secrets/.env` exists, and the operator adds secret lines in their editor after the relaunch.
   - **Packs picked in the setup guide.** When the start line carried `packs=<ids>` (the setup guide asks which packs to prepare and installs their dependencies), those rows are already chosen: say so, walk them first without asking again, then offer the rest. `packs=none` means the guide asked and nothing was picked; offer the table as usual.
2. **`skip`, or nothing picked:** write nothing, and note "packs not set up: run `/agentlayer:configure-skills` after relaunch" for Step 9's status block.

## Step 8b — History (when Step 6d staged `on`)

This runs whether or not Step 8 activated a pack. The home and its packs are written now, so its
first snapshot holds every setting init wrote. Follow `${CLAUDE_PLUGIN_ROOT}/skills/history/SKILL.md` from its step 1
with the offer already answered: skip its step 2 question, then run its steps 3 and 4. Its single
source is the skill; don't restate it here. When
`homeSyncedBy` is set, add the skill's synced-folder sentence to the confirmation line. Record the
outcome for the `<HISTORY_ROW>` in Step 9. `AGENT_HISTORY=off` writes nothing.

---

## Notes for you (the orchestrating Claude)

- **Idempotent.** Step 0 catches re-runs and surfaces the explicit write list. Step 7's facet + index writes preserve operator-curated content (`knowledge/user/*.md`, `knowledge/index.md`) and never replace existing compile output (`knowledge/memory/index.md`). Re-running on an active HOME is safe.
- **No secrets in identity files.** API keys go to `<HOME>/.state/secrets/.env`, which the configure-skills flow creates (Step 8 inline or `/agentlayer:configure-skills` later) and the operator fills in their editor, never to AGENTS/SOUL/IDENTITY/USER.
- **AGENTS.md and .claude/CLAUDE.md are never customised.** Copy verbatim (placeholders substituted). SOUL.md adjusts tone. USER.md gets the user's headline. IDENTITY.md adjusts role.
- **Stage before write.** Build all content through Steps 2–6. Only Step 7 writes to disk.
- **Step 8 delegates, doesn't duplicate.** When the user opts to configure skills inline, *read* `${CLAUDE_PLUGIN_ROOT}/skills/configure-skills/SKILL.md` and follow its pack playbooks. Don't reimplement key-prompts/MCP-writes/permission-grants here — keep configure-skills as the single source of truth so standalone use and inline use behave identically.
- **No `.claude/skills/` creation in Step 7.** That directory is only needed for third-party skill libraries (configure-skills' libraries playbook). Sandbox often denies it; let configure-skills create it lazily.
- **URL fetches are best-effort.** Don't loop retries; note failures and move on. Don't ask the user to confirm the synthesised facts — let them edit later.
