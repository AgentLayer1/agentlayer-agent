# Codex wiring (Step 7c)

## Step 7c — Codex wiring (when the harness is Codex, or the operator also runs Codex here)

Under Codex (`AGENT_HARNESS=codex`) do this without asking. Under Claude Code or Antigravity, probe first with `codex --version` (functionally, as Step 0 probes its tools, never `command -v`): when it doesn't answer, skip this step silently. When it answers, ask once with `AskUserQuestion`: "Do you also run OpenAI Codex from this home?" (options: "Yes, wire it now" / "No, Claude Code only"). A no writes nothing; `$upgrade` run from a Codex session wires the home later.

Codex has no `@-import`, and a plugin can't bundle hooks or an MCP server that know which home they serve, so the wiring lives in the home's `.codex/`: the hooks, the agent's server, a permission profile, the command rules and the plugin's agents. It is generated from the home's Claude settings, so the hosts never drift, and an operator's own values and other entries are kept. Never write those files by hand (`skills/init/scripts/codex-setup.ts` says what each part is for).

Shell commands there reach only the sites the home allows, as under Claude Code: `sandbox.network.allowedDomains` and the `WebFetch(domain:…)` allows of the home's settings, less what the home or the operator blocks. Codex enforces it through a proxy it calls experimental, and its web search and MCP tools don't go through it. To add a site, add it to the home's Claude settings and call `codex_setup` again. Services on this machine (a test database, a dev server) are out of reach too, unless the home sets `sandbox.network.allowLocalBinding`; Codex then opens the local network as well.

Call `codex_setup` with `refreshPluginCopy: true`. It asks Codex to accept the config before writing it. When the tool isn't available, as in a first init from Codex, whose server this step registers, run the generator from the shell. Codex's shell can't write `.codex/`: there, hand the operator the same line for their own terminal, in a `( … )` with both real paths.

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/codex-setup.ts" --home "$HOME_DIR" --write
```

Show the operator each line of `notes`, and `restore`, the line that puts the old files back, when the home had a `.codex/` before. Carry into Step 9 the home's `model` and `model_reasoning_effort`; if they can't use that model, help them choose another and set it in the home's config. If they once registered the agent's server globally (`codex mcp add agentlayer …`), remove that copy with `codex mcp remove agentlayer`.

On native Windows (`$AGENT_PLATFORM=windows`) it runs the same way, but say once that Codex on Windows is unverified: the agent's skills are bash, while Codex runs its shell through PowerShell there.

Then print the user-level note. The home needs none of it but the telemetry export switches (`otel`) and the agent's status line, which Codex ignores in a project config: the rest gives Codex sessions outside any home the same posture, window and privacy. The plugin never writes user-level settings, so generate the paste-ready block and quote it in Step 9 verbatim:

```bash
bun "$PLUGIN_ROOT/skills/init/scripts/codex-user-config.ts" --home "$HOME_DIR" --out "$HOME_DIR/.state/updates/codex-user-config.md"
```

**Trust is the operator's step.** Codex reads a project's `.codex/config.toml` only for a trusted folder (it asks on first launch), and trusts hooks per command by content hash: an untrusted hook does not run at all (silently, under `codex exec`). Note for Step 9: the operator must trust the folder, then run `/hooks` in their next Codex session from this home and trust every entry, or Codex sessions start without the agent's context and are never captured.

**A toolbar button, in cmux.** When `CMUX_WORKSPACE_ID` is set (this session runs inside cmux), ask with `AskUserQuestion`: "Add an OpenAI Codex button to the cmux toolbar?" (options: "Yes, show me what to paste" / "No"). On yes, run the read-only check with this host's button:

```bash
bun "$PLUGIN_ROOT/src/cli.ts" workstations cmux settings --file=cmux --host=codex
```

Exit 0 means the button is already there: say so in one line. Otherwise show its command and the text under **To paste**, in that order, for the operator to merge into `~/.config/cmux/cmux.json` themselves (the sandbox can't write there), then `cmux reload-config` from a cmux tab. The button opens a new tab running `codex`. Never write the file.
