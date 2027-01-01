---
name: responsibilities
description: Ongoing jobs the heartbeat runs on its own. Take one on (interview, hand-run pilot), suggest some from the home's work, or review what runs. Triggers on "take this on", "keep an eye on", "what could you take on", "what are you keeping an eye on", "pause everything", "About the <name> responsibility:". A one-off is a task.
allowed-tools: AskUserQuestion, Read, Grep, Glob, mcp__plugin_agentlayer_agent__responsibility_status, mcp__plugin_agentlayer_agent__responsibility_clear, mcp__plugin_agentlayer_agent__responsibility_write, mcp__plugin_agentlayer_agent__responsibility_commands, mcp__plugin_agentlayer_agent__task_query, mcp__plugin_agentlayer_agent__task_get
---

# Responsibilities

A responsibility is an outcome the agent owns over time ("every PR review comment on my PRs gets a verified answer"), run by the heartbeat on a schedule or on events (`on:`) and judged by a done-when, not a to-do that ends. Each is one file in `extensions/responsibilities/<name>.md` (the home's) over the plugin's and team plugins' files; its state is the heartbeat's. Read and change them only through the tools below, never by editing state.

> **Plugin root:** `${CLAUDE_PLUGIN_ROOT}`. Claude Code writes the real path there when it loads this file; Codex leaves it unfilled, and there the plugin root is the one the session context names, or, in a session without one, this skill's base directory two levels up (the `<skill>` block's `<path>`). The playbooks call it `<plugin root>`.

## Pick the mode

| The operator says | Do |
|---|---|
| "take this on", "keep an eye on X", "every morning check Y", a pasted job | [new](references/new.md) |
| "what could you take on for me?", "what should you be watching?" | [suggest](references/suggest.md) |
| "what are you keeping an eye on?", "review my responsibilities", "About the `<name>` responsibility:", "pause everything" | [review](references/review.md) |
| "pause / resume / retire `<name>`" | `responsibility_write` with `set: { status: paused \| active \| retired }`; resuming a job with no review date and no end date (`until`) sets `pilot`, except the plugin's built-in jobs (`tasks`, `scout`, the card and check jobs), which resume `active`. Say what changed in one line. Under Claude Code, `/heartbeat pause <name>` and `/heartbeat resume <name>` do the same from any tab |
| "run `<name>` now" | Under Claude Code, give them `/heartbeat run <name>` for any tab. Under another host, run `bun "<plugin root>/src/cli.ts" responsibility run <name>` from the home and relay its line. It starts at the runner's next tick. `tasks` runs with `/heartbeat now` or the CLI's `heartbeat emit wake`, `scout` with `/heartbeat scout` or `heartbeat emit scout`. A card job (`handler: card`) posts only on its own clock: its card's Start, from the deck, is the way in |
| "show me what you're running" | The dashboard's Heartbeats page, or the sidebar's jobs; here, `responsibility_status` |
| One thing to do once | Not a responsibility: hand it to a task, and say why |

## Rules every mode keeps

- **Look for overlap first.** `responsibility_status` lists every job and what it owns; change one that covers the ask instead of adding a second.
- **Commands only through `responsibility_commands`,** after saying what each one lets the job do alone. It asks the operator; never work around a no.
- **Nothing runs unattended untried.** A new job is saved as `pilot` only after a hand-run and an empty case in this session; its first unattended run reaches the operator whatever it found.
- **A card with `needsAi` won't run**: this heartbeat runs only checks. Say so before promising a run, a next time or a brief, and offer to do the work here, or to switch the heartbeat to Claude or Codex in Oppi for Mac's settings.
- **Say it in the operator's words**: what it owns and when they'll hear from it, never the file's keys.
