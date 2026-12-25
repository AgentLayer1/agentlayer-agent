# Antigravity (Step 7d)

## Step 7d — Antigravity (when the harness is Antigravity, or the operator also runs it here)

Under Antigravity (`AGENT_HARNESS=antigravity`) generate the note below without asking. Otherwise skip this step silently unless `agy --version` answers (a functional probe, never `command -v`). On native Windows (`$AGENT_PLATFORM=windows`) it runs the same way, but say once that Antigravity on Windows is unverified: no Windows machine has run it yet, its commands run through PowerShell, and its sandbox needs Windows 11 24H2 with the August 2026 update. On every platform, ask once with `AskUserQuestion`: "Do you also run Google Antigravity (`agy`) from this home?" (options: "Yes, set it up" / "No, Claude Code only"). A no writes nothing; the upgrade skill offers it again whenever `agy` is installed.

Antigravity loads this plugin as a plugin of its own, in place from this checkout: its skills, an always-on rule with the glossary for them, the hooks (context at session start, the home's rules on every tool, a capture at each turn's end) and the MCP server, which finds the home from the session's folder. Nothing is written into the home, whose own Claude settings already hold every rule: the plugin's hook applies them on every call there. What else it needs lives in two user-level files the plugin never edits, so a yes generates a paste-ready note:

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/antigravity-user-config.ts" --home "$HOME_DIR" --out "$HOME_DIR/.state/updates/antigravity-user-config.md"
```

The note holds the `~/.gemini/config/plugins.json` entry naming this checkout, and the keys for `~/.gemini/antigravity-cli/settings.json`: the terminal sandbox on, this home's Claude denies (and any the user level adds) as path rules, write access to the code folders, the allowed domains, the ask before `wiring_write`, and the agent's status line (added when there is none, kept when the operator has their own). Quote it in Step 9 verbatim, with three facts the operator needs: the plugin loads in every folder, and outside an agent home it only tells the model that its skills and tools don't apply there (init aside); anything that asks in Claude Code asks through Antigravity's own approval prompt; and a wildcard deny such as `**/.env` is refused by the agent inside an agent home only.

**A toolbar button, in cmux.** When `CMUX_WORKSPACE_ID` is set (this session runs inside cmux), ask with `AskUserQuestion`: "Add an Antigravity button to the cmux toolbar?" (options: "Yes, show me what to paste" / "No"). On yes, run the read-only check with this host's button:

```bash
bun "$PLUGIN_ROOT/src/cli.ts" workstations cmux settings --file=cmux --host=antigravity
```

Exit 0 means the button is already there: say so in one line. Otherwise show its command and the text under **To paste**, in that order, for the operator to merge into `~/.config/cmux/cmux.json` themselves (the sandbox can't write there), then `cmux reload-config` from a cmux tab. The button opens a new tab running `agy`. Never write the file.
