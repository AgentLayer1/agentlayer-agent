# cmux pack

## Set up

Gives a cmux user the AgentLayer sidebar in cmux's Dock (the right sidebar's panel of terminals and browsers): `dashboard.sidebar.html`, the page every home gets beside its dashboard, shown in a chromeless browser. It holds the agent's inbox (proposals and notes), its jobs, its tasks, projects and goals, its reports and recent files, and updates within a second of a change, with no reload. Each agent's page is locked to its own home and is a Dock tab of its own, titled with the agent's name: switching agents is choosing its tab. While the agent's heartbeat runs in a cmux tab, the page's buttons act (Start, Later and Dismiss, a job's Run now, Pause, Resume and Clear, Take a look, Turn on and Discuss, which open a session, and Folder in Finder): the heartbeat runner takes each click, runs it by the sidebar's click grammar and answers on the page. Without a running heartbeat the buttons copy the command to run. Sessions stay with cmux: the recommended Sessions button opens the cmux Manager. There are no MCP tools, keys or permissions. **macOS with cmux 0.65.2 or later.**

**(1) Check cmux:** `test -d /Applications/cmux.app && echo CMUX || echo NO_CMUX`. On `NO_CMUX`, stop: the sidebar needs the cmux app, from https://cmux.com.

**(2) Recommended settings.** cmux draws with Ghostty's engine and reads its settings. Check both files against the recommended ones the plugin ships (`install/templates/`); the check only reads:

```bash
bun "<plugin root>/src/cli.ts" workstations cmux settings --file=ghostty
bun "<plugin root>/src/cli.ts" workstations cmux settings --file=cmux
```

In a session started with `agent` (this agent has its own Claude subscription), the cmux check recommends `agent` for the Claude Code button; pass `--launcher=claude` or `--launcher=agent` to choose. Add `--host=` with each of Codex and Antigravity that `packs_status` reports `ready` (comma-separated, `--host=codex,antigravity`), so their buttons are recommended too. Each prints how many recommended settings are already set, what's missing, and what the operator set differently (theirs are kept, never flagged as wrong). When something is missing it also prints the command to run and, under **To paste**, the text to copy. Show the operator both, in that order: they copy the text, then run the command themselves in a terminal. Don't write either file. For cmux's JSON the command backs the file up and opens it in CotEditor, where they merge the fragment by hand. Exit 0 means nothing is missing, so say so in one line and move on.

The Sessions button opens the open-source cmux Manager, one file in cmux's sidebar folder. When `~/.config/cmux/sidebars/manager.js` is missing, hand the operator its install line to run in their terminal (running it again updates it):

```
mkdir -p ~/.config/cmux/sidebars && curl -fsSL https://raw.githubusercontent.com/AgentLayer1/cmux-custom-manager/main/dist/manager.js -o ~/.config/cmux/sidebars/manager.js
```

**(3) Install.** The sandbox can't write `~/.config/cmux/`, so hand the operator this line to run in a cmux terminal:

```
bun "<plugin root>/src/cli.ts" workstations sidebar install --home="<HOME_DIR>"
```

It checks the cmux version, writes this home's page, gives the agent its own control in `~/.config/cmux/dock.json` (backed up first), and opens its tab in this window's Dock, titled with its name and without an address bar. Each other agent home on the Mac gets its own tab with the same line, run with its own `--home`. Running it again is always safe, and it is how a closed tab comes back: when the agent's tab isn't in the Dock, it rebuilds the Dock from the config, which brings back every agent's tab, stacked (drag one onto another's tab bar to make tabs; cmux 0.65 can leave a line where the sections met, which `cmux right-sidebar toggle`, run twice, clears). "Run this again from a terminal inside cmux" means it ran outside cmux. For the buttons to act, the agent's heartbeat runs in a cmux tab (`/heartbeat`).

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
