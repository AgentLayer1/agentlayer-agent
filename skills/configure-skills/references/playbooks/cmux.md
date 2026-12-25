# cmux pack

## Set up

Gives a cmux user the AgentLayer sidebar: `dashboard.sidebar.html`, the page every home gets beside its dashboard (its inbox, jobs, tasks, projects, goals, reports and recent files), as a Dock tab of the agent's own in cmux's right sidebar, titled with its name. Its buttons act while the agent's heartbeat runs in a cmux tab, and copy their command otherwise. There are no MCP tools, keys or permissions. **macOS with cmux 0.65.2 or later.**

**(1) Check cmux:** `test -d /Applications/cmux.app && echo CMUX || echo NO_CMUX`. On `NO_CMUX`, stop: the sidebar needs the cmux app, from https://cmux.com.

**(2) Recommended settings.** cmux draws with Ghostty's engine and reads its settings. Check both files against the recommended ones the plugin ships (`install/templates/`); the check only reads:

```bash
bun "<plugin root>/src/cli.ts" workstations cmux settings --file=ghostty
bun "<plugin root>/src/cli.ts" workstations cmux settings --file=cmux
```

In a session started with `agent` (this agent has its own Claude subscription), the cmux check recommends `agent` for the Claude Code button; pass `--launcher=claude` or `--launcher=agent` to choose. Add `--host=` with each of Codex and Antigravity that `packs_status` reports `ready` (comma-separated, `--host=codex,antigravity`), so their buttons are recommended too. Each prints how many recommended settings are already set, what's missing, and what the operator set differently (theirs are kept, never flagged as wrong). When something is missing it also prints the command to run and, under **To paste**, the text to copy. Show the operator both, in that order: they copy the text, then run the command themselves in a terminal. Don't write either file. For cmux's JSON the command backs the file up into this home's `.state/updates/` and opens it in CotEditor, where they merge the fragment by hand. Exit 0 means nothing is missing, so say so in one line and move on.

The Sessions button opens the open-source cmux Manager, one file in cmux's sidebar folder. When `~/.config/cmux/sidebars/manager.js` is missing, hand the operator its install line to run in their terminal (running it again updates it):

```
mkdir -p ~/.config/cmux/sidebars && curl -fsSL https://raw.githubusercontent.com/AgentLayer1/cmux-custom-manager/main/dist/manager.js -o ~/.config/cmux/sidebars/manager.js
```

**(3) Install.** The sandbox can't write `~/.config/cmux/`, so hand the operator this line to run in a cmux terminal:

```
bun "<plugin root>/src/cli.ts" workstations sidebar install --home="<HOME_DIR>"
```

It checks the cmux version, writes this home's page, gives the agent its own control in `~/.config/cmux/dock.json` (backed up into this home's `.state/updates/` first), and opens its tab in this window's Dock, titled with its name and without an address bar. Each other agent home on the Mac gets its own tab with the same line, run with its own `--home`. Running it again while the tab is open changes nothing, and it is how a closed tab comes back: when the agent's tab isn't in the Dock, it rebuilds this window's Dock from the config, which brings back every agent's tab, stacked (drag one onto another's tab bar to make tabs), and closes any Dock tab the config doesn't list. "Run this again from a terminal inside cmux" means it ran outside cmux. For the buttons to act, the agent's heartbeat runs in a cmux tab (`/heartbeat`), which takes the agent's emoji and name with `#background` after them (`🐙 Oppi #background`) while it runs, so the Manager's session list leaves it out; `/heartbeat off` gives the tab its own title back.

**(4) Summary:**

```
✅ cmux pack activated.

Sidebar:           a Dock tab for this agent (dashboard.sidebar.html, from ~/.config/cmux/dock.json)
Buttons:           act while the heartbeat runs in a cmux tab; otherwise they copy
Tool permissions:  none
Keys:              none
```

## Remove

- Close this agent's tab in the Dock, and remove its control (the `agentlayer-<name>` entry whose `url` is this home's page) from `~/.config/cmux/dock.json` so a rebuilt Dock doesn't bring it back; other agents' controls stay. A Mac set up before the Dock sidebar may still have the older native sidebar's file, `~/.config/cmux/sidebars/agentlayer.js`, which nothing updates now: the operator deletes it in their own terminal (the sandbox can't write `~/.config/cmux/`).
