# Preflight (Steps 0b–0c)

## Step 0b — Registration preflight

The plugin only loads next session if the host's registration matches what this release
ships: the checkout's catalogs are named `agentlayer-dev`, consumers install
`agentlayer@agentlayer` from `AgentLayer1/agentlayer-agent-marketplace`. A registration
made under an older name (a checkout registered as `agentlayer`, a retired marketplace repo,
a Codex marketplace whose catalog was renamed) keeps this session alive but breaks the next,
and Codex's copy of a clone, older than this release or with skill text changed since
(`stale-copy`), keeps Codex reading the old skills, since Codex never refreshes that one. Step 4's
codex wiring does, through `codex_setup`, so a `stale-copy` finding is printed for the record and
never handed to the operator to run. A `turned-off` one is their own choice: say it, and leave the
command to them.
Check before anything else:

```bash
bun "$PLUGIN_ROOT/skills/upgrade/scripts/registration-check.ts" --home "$HOME_DIR"
```

It reads the host registries and the home's settings, writes nothing, and prints
`{ ok, findings, settings, warnings }`. A `warnings` entry names a registry file that did not
parse; carry it into the Step 6 report as a `manual:` note. `ok: true` means no finding and
no settings rename → continue to Step 1. Otherwise (a finding, a rename, or both):

1. Print every finding's `detail` and its `commands` **verbatim**, in a fenced block, in the
   order given. They are `/plugin` slash commands (Claude Code) or `codex plugin` shell
   commands; a skill cannot run either, and `/plugin marketplace remove` uninstalls the plugin
   it brought, which is why the install line follows it.
2. Apply `settings` now, not in Step 4: Step 1 may end this run early (already up to date,
   stale code), and a home whose key names a marketplace that no longer exists loads no plugin
   next session. Copy each home settings file (`settings.json`, `settings.local.json`) that
   holds one of the keys to `$DATA_DIR/updates/registration-$(date +%Y%m%d-%H%M%S)/`, then
   `Read` it, rename the `enabledPlugins` key and the `extraKnownMarketplaces` key from `from` to
   `to` (values untouched, nothing else changes), and `Write` the full JSON back. Name the backup
   path in the Step 6 report.
3. When a finding other than `stale-copy` and `turned-off` is left, ask once (`AskUserQuestion` under Claude
   Code; plain text under Codex): "Run the registration commands above now, then continue?"
   Either answer continues this upgrade;
   the commands need a relaunch to take effect, and the Step 6 report repeats them as a
   `manual:` note until a later run finds `ok: true`.

## Step 0c — Host version gate

The plugin is built against the Claude Code and Codex versions in each host's adapter (`floor` in `src/hosts/adapters/claude/host.ts`, `src/hosts/adapters/codex/host.ts`),
with no backwards compatibility: an older host is refused, never shimmed.

```bash
bun "$PLUGIN_ROOT/src/cli.ts" hosts            # add --codex when this session runs under Codex
```

It prints `{ ok, hosts: [{ name, required, installed, floor, state, update }] }` and exits 1 when
a required host is below its floor. bun is always required; Claude Code for a home that enables
the plugin for it; Codex for a home wired for it (`.codex/hooks.json`) or a Codex session (`--codex`); Antigravity (`agy`) when the user's
`~/.gemini/config/plugins.json` loads this checkout; an absent host stops nothing.
`ok: true` → continue, and keep each required host that is `absent` for the report: this home was set up for it,
and it isn't on this computer any more. When that is Claude Code, this session runs under Codex, and
`bun "$PLUGIN_ROOT/src/cli.ts" hosts use` says sessions open in Claude Code, ask once: "Start and Discuss open your agent in
Claude Code, which isn't on this computer. Open it in Codex from now on?" A yes runs, from the home,
`bun "$PLUGIN_ROOT/src/cli.ts" hosts use codex`. Otherwise print each `outdated` required host on its own line
with its `update` command, tell the operator to update and relaunch, then re-run this, and
**stop**: nothing below this line runs on an outdated host.

Then go back to Step 1 in the skill's `SKILL.md`.
