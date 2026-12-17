# cmux pack

## Set up

Gives a cmux user the AgentLayer sidebar: one native panel in cmux's right sidebar for every agent home on the Mac that joins it, under the cmux Manager's header and tallies, with four tabs, each for the agent of the workspace you're in. **Sessions** lists every agent session, sorted by what needs you (cmux Manager), with the agent's proposals and notes in INBOX above them; it is where the sidebar opens, and its search row carries the agent's dashboard, roadmap and Finder buttons. **Projects**: a search over its tasks; a Tasks card with every live task counted, what's overdue or due this week, and the agenda by due date with each task badged with its project; then its projects grouped at work, blocked and quiet, each card with its counts, progress in the project's colour and next task, opening into its roadmap, pins and tasks. A switch beside its search shows the **Goals** instead: the year's theme, then today, this week, this month and this year, each goal with its headline, what counts as done and the block's notes, read from the goal blocks in TASKS.md. **Reports**: a search; its pins, then its newest reports by day, each card badged with its kind. **Recent**: the home's newest changed files by day, with a search. A task or report opens as a full tab, formatted. There are no MCP tools, keys or permissions: the plugin's CLI writes `~/.config/cmux/sidebars/agentlayer.js`, and every dashboard refresh (which every task change triggers) puts this home's latest projects, tasks, pins and reports in it, writing only when something changed. cmux redraws within a second and returns to Sessions. **macOS with cmux 0.65.2 up to 2.0, which dropped custom sidebars; install refuses 2.0 and points at 0.65.2.2.**

**(1) Check cmux:** `test -d /Applications/cmux.app && echo CMUX || echo NO_CMUX`. On `NO_CMUX`, stop: the sidebar needs the cmux app, from https://cmux.com.

**(2) Recommended settings.** cmux draws with Ghostty's engine and reads its settings. Check both files against the recommended ones the plugin ships (`install/templates/`); the check only reads:

```bash
bun "<plugin root>/src/cli.ts" cmux settings --file=ghostty
bun "<plugin root>/src/cli.ts" cmux settings --file=cmux
```

In a session started with `agent` (this agent has its own Claude subscription), the cmux check recommends `agent` for the Claude Code button; pass `--launcher=claude` or `--launcher=agent` to choose. Add `--host=` with each of Codex and Antigravity that `packs_status` reports `ready` (comma-separated, `--host=codex,antigravity`), so their buttons are recommended too. Each prints how many recommended settings are already set, what's missing, and what the operator set differently (theirs are kept, never flagged as wrong). When something is missing it also prints the command to run and, under **To paste**, the text to copy. Show the operator both, in that order: they copy the text, then run the command themselves in a terminal. Don't write either file. For cmux's JSON the command backs the file up and opens it in CotEditor, where they merge the fragment by hand. Exit 0 means nothing is missing, so say so in one line and move on.

**(3) Install.** The sandbox can't write `~/.config/cmux/`, and cmux's CLI only answers from a terminal inside cmux, so hand the operator this line to run in a cmux terminal:

```
bun "<plugin root>/src/cli.ts" cmux sidebar install --home="<HOME_DIR>"
```

It checks the cmux version, adds this home to the sidebar (starting the file if this is the first home), has cmux validate it under a staging name so a rejected file never replaces the installed one, and selects it in the right sidebar. It ends with "<name> is in the AgentLayer sidebar." "cmux didn't accept the sidebar" almost always means it ran in a terminal outside cmux. Every other agent home on the Mac joins with the same line, run with its own `--home`.

**(4) Summary:**

```
✅ cmux pack activated.

Sidebar:           ~/.config/cmux/sidebars/agentlayer.js (this home joined)
Tool permissions:  none
Keys:              none

Show it:           cmux right-sidebar set custom agentlayer
Refresh by hand:   bun "<plugin root>/src/cli.ts" cmux sidebar refresh --home="<HOME_DIR>"
```

## Remove

- Hand the operator `bun "<plugin root>/src/cli.ts" cmux sidebar remove --home="<HOME_DIR>"` to run in their own terminal (the sandbox can't write `~/.config/cmux/`). Other homes stay in the sidebar; when this was the last one the file is deleted, and `cmux right-sidebar set files` picks another right sidebar.
