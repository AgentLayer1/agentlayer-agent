---
name: upgrade
description: Apply pending HOME migrations after a plugin code update, which never touches a home's scaffolded files (AGENTS.md, SOUL.md, settings, rules) or runs bun install. Reads the CHANGELOG's Upgrade blocks since the home's baseline, backs up, installs when needed, applies what's needed to work, and asks before touching anything you may have personalized. Use when the SessionStart banner / dashboard shows "upgrade available" or "enable update tracking", or the user says "upgrade the agent", "apply the update", "I just ran /plugin update".
allowed-tools: Bash, Read, Write, Edit, mcp__plugin_agentlayer_agent__ping, mcp__plugin_agentlayer_agent__run_upgrade, mcp__plugin_agentlayer_agent__codex_setup, mcp__plugin_agentlayer_agent__github_fast_forward
---

# Upgrade — apply pending HOME migrations

`/plugin update` pulls new plugin **code**. It does **not** touch this home's
scaffolded files (`AGENTS.md`, `.claude/CLAUDE.md`, `SOUL.md`, `IDENTITY.md`, `.claude/settings.json`,
`.claude/rules/`, `knowledge/concepts/`) — those were copied from `templates/`
during `/init` — and it does **not** run `bun install`, so a release that added an
MCP dependency leaves the server unable to start until deps are installed.

This skill closes that gap. The contract is the plugin's `CHANGELOG.md`: each
release carries a machine-actionable `### Upgrade` block. This skill reads them
from the home's recorded baseline up to the installed version and reconciles.

**Bias to safety — this is the operator's whole brain.** Always back up before
writing. Never overwrite a file wholesale. Never delete a section you don't
recognize. Auto-apply only what the producer marked mandatory/additive/deps;
ask before anything optional.

**Wiring writes.** Every write into the home's wiring (`.claude/`, `.codex/`, `.agents/`, `.mcp.json`) is a
`Write (wiring)`, however a step spells it (`Write`, `Edit`, `cp`, a redirect, a restore from the backup).

> **Plugin root:** `${CLAUDE_PLUGIN_ROOT}`. Step 0 sets `PLUGIN_ROOT` from it; playbook commands use `$PLUGIN_ROOT`, `$HOME_DIR` and `$DATA_DIR` as Step 0 resolved them.

## Steps

Steps 0 and 1 are below. The rest are playbooks in `references/playbooks/`: read one when the run reaches it, not before.

| Steps | Playbook | What happens |
|---|---|---|
| 0 | below | Paths and versions; a git checkout brought current |
| 0b–0c | [preflight](references/playbooks/preflight.md) | Registration preflight, host version gate |
| 1 | below | The guards and the release window |
| 2–4 | [actions](references/playbooks/actions.md) | Parse the `### Upgrade` actions, back up, apply each kind |
| 5 | [baseline](references/playbooks/baseline.md) | Stamp, auto-mode block |
| 6 | [report](references/playbooks/report.md) | Run the skills a release names, then report and end |

## Step 0 — Resolve paths + versions

```bash
HOME_DIR="${AGENT_HOME:-$PWD}"
DATA_DIR="$HOME_DIR/.state"
[ -f "$DATA_DIR/version.json" ] || echo "NOT_AN_AGENT_HOME: $HOME_DIR"
PLUGIN_ROOT="${CLAUDE_PLUGIN_ROOT:-<SKILL_BASE_DIR>/../..}"   # Claude Code fills the variable in; under Codex set PLUGIN_ROOT to the plugin root the session context names, or with none replace <SKILL_BASE_DIR> with this skill's base directory (the <skill> block's <path>)
[ -d "$PLUGIN_ROOT/.claude-plugin" ] || echo "SET PLUGIN_ROOT: $PLUGIN_ROOT is not the plugin checkout"

# Detect whether the loaded plugin is a git checkout (directory marketplace /
# developer clone); a version-pinned cache dir is handled by the AVAILABLE guard below.
git -C "$PLUGIN_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 && echo "GIT_CHECKOUT" || echo "NOT_A_CHECKOUT"

INSTALLED=$(grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' "$PLUGIN_ROOT/.claude-plugin/plugin.json" | head -1 | sed 's/.*"\([^"]*\)"$/\1/')
VERSION_FILE="$DATA_DIR/version.json"
# NOT_AN_AGENT_HOME → STOP before any write: $HOME_DIR has no marked data
# dir, so it isn't this agent's scaffolded home (likely a code repo or a
# mislaunched session). Tell the operator to set AGENT_HOME or relaunch from
# the agent home.
if [ -f "$VERSION_FILE" ]; then
  BASELINE=$(grep -o '"templateVersion"[[:space:]]*:[[:space:]]*"[^"]*"' "$VERSION_FILE" | head -1 | sed 's/.*"\([^"]*\)"$/\1/')
else
  BASELINE=""
fi
# `$INSTALLED` is the version of the copy that ACTUALLY loaded, because
# CLAUDE_PLUGIN_ROOT is that copy. Never read the version from
# ~/.claude/plugins/installed_plugins.json: for a directory-type marketplace its
# record lags the live source, so trusting it fires the stale-code guard on a home
# that is already current.
#
# When that loaded copy IS a version-pinned cache dir
# (~/.claude/plugins/cache/<mkt>/<plugin>/<version>), the CHANGELOG bundled beside
# it cannot mention a newer release — so check the marketplace source for one.
# Advisory and best-effort: any miss leaves AVAILABLE empty and changes nothing.
AVAILABLE=""
case "${PLUGIN_ROOT%/}" in
  */plugins/cache/*)
    PLG=$(basename "$(dirname "${PLUGIN_ROOT%/}")")
    MKT=$(basename "$(dirname "$(dirname "${PLUGIN_ROOT%/}")")")
    SRC=$(MKT="$MKT" bun -e 'const fs=require("node:fs"),os=require("node:os"),p=require("node:path");
      try{const j=JSON.parse(fs.readFileSync(p.join(os.homedir(),".claude/plugins/known_marketplaces.json"),"utf8"));
      process.stdout.write(j[process.env.MKT]?.installLocation ?? "")}catch{}' 2>/dev/null)
    for cand in "$SRC/.claude-plugin/plugin.json" "$SRC/$PLG/.claude-plugin/plugin.json" "$SRC/plugins/$PLG/.claude-plugin/plugin.json"; do
      if [ -n "$SRC" ] && [ -f "$cand" ]; then
        AVAILABLE=$(grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' "$cand" | head -1 | sed 's/.*"\([^"]*\)"$/\1/')
        break
      fi
    done
    ;;
esac
echo "installed=$INSTALLED baseline=${BASELINE:-<none>} available=${AVAILABLE:-<n/a>}"
ls "$PLUGIN_ROOT/CHANGELOG.md" >/dev/null 2>&1 || echo "NO CHANGELOG"
```

Confirm `$HOME_DIR` is a real agent home (its `.state/version.json` records this plugin). If not, stop and tell
the user to run this from their agent home (or set `AGENT_HOME`). One case is repaired instead: the file is there
with no `plugin` key at all, and the operator confirms this is this agent's home. Add `"plugin": "agentlayer"` to it
with `Edit`, changing nothing else, then have them relaunch and re-run this. A file that names another plugin is
another agent's home: stop.

**Under Codex, a marketplace install → refresh the plugin copy first.** Codex updates a marketplace plugin by itself and
deletes the folder the last version was in, so every home runs from one fixed copy instead,
`~/.local/state/agentlayer/plugin/`, which only this step changes. When this skill's own `<path>` sits under
`<Codex folder>/plugins/cache/<marketplace>/agentlayer/<version>/`, call `run_upgrade` with
`{ copy: true, pluginRoot: "<that version folder>" }`. It copies that version with its packages (several minutes while
Chromium downloads) and leaves the old copy working when anything fails.

- `ok: true`, and `changed` is true or `ping`'s `version` isn't the result's `version`: this session's tools are not that
  code yet, and this home may still name the folder they came from. Call `codex_setup`, which points it at the copy; when
  that is refused, show its `stderr`. Have the operator quit, start Codex again from the home (and trust the hooks, when it
  asks) and run this again. **Stop.**
- `ok: true` otherwise: already that version. `PLUGIN_ROOT` is the result's `dir`, `INSTALLED` its `version`, and
  `AVAILABLE` empty; carry on.
- `ok: false`: show `message`. When it names the operator's own clone, `PLUGIN_ROOT` is the one the session context names;
  carry on. Otherwise stop.

**Under Codex, when `run_upgrade` isn't among your tools, or takes no `copy`,** the home isn't connected, or was by a release
from before that copy. Hand the operator this line for their own terminal, both paths real (`<PLUGIN_ROOT>` is the folder this
skill was loaded from). Then they quit, start Codex here again, trust the folder and the hooks when it asks, and run this
again. **Stop.**

```bash
( bun "<PLUGIN_ROOT>/skills/init/scripts/codex-connect.ts" --home "<HOME_DIR>" )
```

**`GIT_CHECKOUT` → bring the plugin code current before reading versions.** Call
`github_fast_forward` with `repos: ["<PLUGIN_ROOT>"]` — it runs outside the Bash
sandbox (where SSH remotes have no agent access), fetches over HTTPS with the
read-only PAT, or with none when the repo is public, and is strictly forward-only:
a dirty, off-main, or diverged checkout is reported, never touched. Read its
per-branch status:

- `UPDATED` — code moved. The on-disk CHANGELOG and templates (what this skill
  applies) are now current: re-read `INSTALLED` from `plugin.json`, proceed with the
  reconcile, and finish by telling the user to restart the session (its loaded
  skill/MCP code is still the old copy).
- `CURRENT` — already latest; proceed.
- `SKIPPED_DIRTY` / `AHEAD` / `NOT_FAST_FORWARD` — a developer mid-work: say so,
  leave the checkout alone, proceed with what's on disk.
- `NOT_CONFIGURED` (a private fork, and no token for it) / `FETCH_FAILED` — say the
  code may be stale and proceed with what's on disk. Never pull in the shell instead:
  the sandbox keeps SSH keys from it, so it asks the operator for nothing.

Next, read [preflight](references/playbooks/preflight.md) and run Steps 0b and 0c, then Step 1 below.

## Step 1 — Determine what to apply (guards + window)

Read `$PLUGIN_ROOT/CHANGELOG.md`. Each release is a `## [x.y.z] - DATE` heading
with an `### Upgrade` block (format documented at the top of the CHANGELOG).

- **The running server is older than the code on disk** → call the `ping` tool and
  compare its `version` with `$INSTALLED`. They differ when the plugin code was updated
  (a marketplace pull, or a merge into a directory-marketplace checkout) while this
  session's MCP server kept running: skills and hooks already read the new files, but
  `run_upgrade` and every other tool are still the old process. In that state a
  `script:` action comes back `found: false` from a server that has no such script, and
  the skill would read that as "already applied". Tell the user to quit, start a new
  session from the home and re-run this; **stop**. (A server that returns no `version` field predates this
  check — proceed.)
- **No CHANGELOG / no entries** → the installed plugin predates release tracking.
  Tell the user there's nothing to apply; stop.
- **`BASELINE` present and `BASELINE == INSTALLED`** → "Already up to date (vX)." Four checks still
  run before stopping, in this order, all in Step 4: the **init baseline** (a checkout stamped with
  a version can gain a tool or grant under that same version, and an ask-only tool is refused until
  its `permissions.ask` rule exists), then the **codex wiring** and **antigravity**, which read the
  reconciled rules, then the **agent command**, which sits in the shell profile and not in the home.
  None is a migration or has a version (an existing, current home run from Codex for the first time has no `.codex/` yet; one taken to Antigravity has no user settings for it yet,
  and the setup line in `hosts status` sends the operator here for the note; switching marketplaces
  or checkouts at the same version leaves the footer pinned to the old path, and the SessionStart
  banner sends the operator here for exactly that), so they must not hide behind the release range.
  This path never reaches Step 6, so show here what Step 6 would: the baseline's `changes`, `manual` and
  `restore`, the Codex wiring's `notes` and `restore`, the re-trust line, any owed install lines, the
  Antigravity note's `manual:` line, and the agent command's line when it's an older one. Then stop.
- **`BASELINE` present and `BASELINE` newer than `INSTALLED`** (downgrade / stale code) →
  refresh the plugin per **Refreshing a cache install** below, then have the user
  restart and re-run this. Stop.
- **`AVAILABLE` set and newer than `INSTALLED`** (the loaded copy is a pinned cache dir
  and the marketplace source has a newer release) → the CHANGELOG next to that copy
  predates the newer release, so its migrations can't be read from here and the home
  would silently reconcile to an older template set. Refresh the plugin per
  **Refreshing a cache install** below, then have the user restart and re-run this.
  Stop — unless they'd rather land the older baseline now and upgrade again after.

  **Refreshing a cache install.** Under Codex, Step 0 already brought the copy to the newest version Codex has fetched, so
  have the user fetch a newer one in their own terminal:
  `codex plugin marketplace upgrade <marketplace> && codex plugin add agentlayer@<marketplace>`.
  Under Claude Code, try it for the user first — probe whether the CLI
  exposes plugin management (`claude plugin --help`); if it does, run
  `claude plugin marketplace update <marketplace>` then
  `claude plugin update agentlayer@<marketplace>`. If the subcommand doesn't exist,
  fall back to telling them to run `/plugin marketplace update <marketplace>` and
  `/plugin update agentlayer@<marketplace>` themselves. Either way a session restart
  follows before re-running this skill.
- **`BASELINE` present, `< INSTALLED`** → **range mode**: select entries with
  `baseline < version <= installed`.
- **No `version.json`** → **onboard mode** (this home predates update tracking, e.g.
  installed before this feature): select **all** entries with `version <= installed`.
  Every action below is idempotent, so replaying the full history against an
  already-mostly-correct home is safe and self-healing — it converges the home to
  the current templates and stamps a baseline going forward.

If the CHANGELOG's newest version is **below** `INSTALLED` (producer bumped
`plugin.json` but didn't log the release), warn the user and proceed with whatever
entries exist.

On the same-version path, the four checks are in [actions](references/playbooks/actions.md) (Step 4), and Step 6's wording is in [report](references/playbooks/report.md). Otherwise read [actions](references/playbooks/actions.md) next.
