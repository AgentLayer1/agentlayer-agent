---
name: move-in
description: Bring what another AI knows about the operator into the brain, from a web AI's memory (ChatGPT, Claude, Gemini, Perplexity) through one prompt, or local Claude Code, Codex, Antigravity and Cursor folders. Triggers on "bring my history", "import my ChatGPT history", "move from Cursor", /move-in.
---

# move-in — bring your history

People stay with one AI because it knows them. This skill moves that knowledge into the brain, so the agent starts from what the old one knew, whichever model reads it next. Two sources, one playbook each:

| The ask | Playbook |
|---|---|
| A web or desktop AI app: ChatGPT, Claude, Gemini, Perplexity, another | [web](references/playbooks/web.md) |
| Coding agents on this computer: Claude Code, Codex, Antigravity, Cursor (now Grok Build); "my sessions"; setup's saved picks; the welcome's **Absorb your history** | [local](references/playbooks/local.md) |
| Just "bring my history" | Ask once which: an AI app, this computer, or both. Both runs web first: it's quick |

> **Plugin root:** `${CLAUDE_PLUGIN_ROOT}`. Claude Code fills this in; under Codex, use the plugin root the session context names, or this skill's base directory two levels up. Playbooks write `<plugin root>` for it.

## Rules

- **The operator picks; nothing is picked for them.** No folder or memory file goes in unless they chose it, so a second agent never takes in another's work. Only `history_scan`'s rows can be imported: never a path typed in from elsewhere.
- **Warn before a big first move.** A large import uses a large share of the plan's usage the first time, and much less afterwards, since later runs read only newer sessions. The local playbook says when and how.
- **What it brings stays on this computer.** Notes land in the inbox with secrets scrubbed, and the compile files them like any other input.
- **Close with what was learned.** End on a table of what the brain now knows and where it lives, then what was left out (dropped sessions, skipped folders), so the operator can correct a wrong fact in plain words.
