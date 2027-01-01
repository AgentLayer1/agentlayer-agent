# Preflight (Steps 0–0b)

## Step 0 — Resolve HOME and check idempotency

The agent's home is **the current working directory** — whatever directory the user launched `claude` from (`AGENT_HOME` overrides it; set it only on a machine with exactly one agent home, see Step 9). The convention for a fresh home is **`~/Documents/Agents/<AgentName>`**: the brain lives in Documents as a browsable vault, and code repos live flat in a separate tree (e.g. `~/Developer/<Org>/<repo>`) — never inside the home. Init scaffolds into cwd only, so when cwd isn't where the home should live, the fix is to relaunch from the right directory, not to scaffold remotely.

```bash
HOME_DIR="${AGENT_HOME:-$PWD}"
if [ "$HOME_DIR" -ef "$HOME" ]; then
  echo "CWD_IS_THE_USER_FOLDER"
elif [ -f "$HOME_DIR/SOUL.md" ]; then
  echo "ALREADY_INITIALIZED at $HOME_DIR"
elif git -C "$HOME_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "CWD_IS_A_REPO at $HOME_DIR"
fi
[ -d "$HOME/Library/Mobile Documents/com~apple~CloudDocs/Documents" ] && echo "ICLOUD_DOCUMENTS_SYNC=on"
```

`SOUL.md` is the idempotency marker here, and **deliberately not the `.state/` data dir**
that the resolver and every runtime guard key on. Those answer "is this *this* agent's
home"; init asks the broader question "would scaffolding here destroy something", and the
answer is yes for any agent's home, not just this one. Every agent's home carries a
`SOUL.md` and only this one's data dir records this plugin, so the wider marker is what
stops a re-run from overwriting a *sibling* agent's identity files. Don't "fix" this to
match the others. (`AGENTS.md` would be wrong in the other direction — it may pre-exist in
any project the plugin is installed into, and init appends to it when it does.)

Act on the probes before anything else:

- **`CWD_IS_THE_USER_FOLDER`** — an agent here would share its settings with every project on the machine, since `~/.claude` would be its own. Say so, print the same `mkdir -p … && cd … && claude` line as below, and **STOP**; there is no "here anyway".
- **`CWD_IS_A_REPO`** — cwd is inside a git work tree that isn't an agent home: almost certainly a code repo, and scaffolding a brain into a repo pollutes it (SOUL.md, knowledge/, `.state/` all land in the working tree). `AskUserQuestion`:

  > **This looks like a code repo, not a home for the agent's brain.** You launched `claude` in `<HOME_DIR>`, which is a git repository without an agent scaffold. Where should the home live?
  > - **`~/Documents/Agents/<AgentName>` (recommended)** — exit, `mkdir -p` it, relaunch `claude` there, re-run `/agentlayer:init`
  > - **Here anyway** — I understand the scaffold lands inside this repo

  On the recommended pick, print the exact `mkdir -p ~/Documents/Agents/<AgentName> && cd ~/Documents/Agents/<AgentName> && claude` line and **STOP** — the rest of the wizard runs in the relaunched session. Only "Here anyway" continues.

- **`ICLOUD_DOCUMENTS_SYNC=on`** (macOS, and only relevant when the home is under `~/Documents`) — surface a one-line FYI and continue, never warn or block: *"Heads-up: your Documents folder syncs to iCloud, so the agent's knowledge and secrets will sync with it."*

**Detect the operating system.** Several later steps scaffold OS-specific content — the timezone probe (Step 4), the external-storage suggestion (Step 5c), the security deny-list (Step 7), and the `{{PLATFORM}}` line recorded in AGENTS.md. Resolve it once here. Claude Code's Bash tool runs under Git Bash on Windows, so `uname` is available everywhere.

```bash
case "$(uname -s)" in
  Darwin)               AGENT_PLATFORM="macos";   PLATFORM_LABEL="macOS" ;;
  MINGW*|MSYS*|CYGWIN*) AGENT_PLATFORM="windows"; PLATFORM_LABEL="Windows" ;;
  Linux)
    if grep -qiE "microsoft|wsl" /proc/version 2>/dev/null; then
      AGENT_PLATFORM="wsl";   PLATFORM_LABEL="Windows (WSL2)"
    else
      AGENT_PLATFORM="linux"; PLATFORM_LABEL="Linux"
    fi ;;
  *)                    AGENT_PLATFORM="unknown"; PLATFORM_LABEL="$(uname -s)" ;;
esac
echo "AGENT_PLATFORM=$AGENT_PLATFORM"
```

Carry `$AGENT_PLATFORM` and `$PLATFORM_LABEL` through the rest of the walk.

**Detect the harness.** The agent runs under Claude Code, OpenAI Codex or Antigravity, and a few later steps differ by host. Codex wraps this skill's text in a `<skill>` block with a `<path>`, invokes skills as `$agentlayer:<name>`, and delivers the agent's identity stack as a `developer` message whose first line reads `<!-- agent static context · harness: codex …`; Antigravity's session context carries `harness: antigravity` in its first comment, in a new folder too; Claude Code prefixes the skill with `Base directory for this skill:` and loads the stack through the `.claude/CLAUDE.md` `@-imports`. Set `AGENT_HARNESS` to `codex`, `antigravity` or `claude` and carry it through the walk.

**Resolve the plugin checkout.** `$PLUGIN_ROOT` is the plugin root SKILL.md names. Wherever a later step says `<plugin root>` or `$PLUGIN_ROOT`, put that path in its place.

**Check prerequisites — bail early if a show-stopper is missing.** The agent's MCP server, all four hooks, and the CLI launch via `bun`, so it's a hard requirement; `git` backs the version-controlled knowledge tree, the session git-activity context, and worktrees. `python3` is **optional but recommended** — the agent is TypeScript-first, but some tooling and integrations still reach for Python, so having it on PATH avoids friction later. `uv` is **recommended** alongside it: the manual runs Python scripts through `uv run --with <packages>`, and without `uv` the agent is left with `pip`, which the Python guard below denies. On macOS both `git` and `python3` come with the Xcode Command Line Tools (`xcode-select --install`); neither needs Homebrew. `gh` is **conditional**: nothing else uses it, but every GitHub-pack tool shells out to it — including `github_fast_forward`, which is what keeps the code checkouts current during `/agentlayer:sync`. It is not bundled with Claude Code or this plugin, so on macOS it means Homebrew (`brew install gh`) and on Windows winget (`winget install --id GitHub.cli`). Probing it here turns a mid-session throw into a note the operator can act on before they tick the pack. `poppler` is **optional** as well: the Read tool renders PDF pages through its `pdftoppm` binary, so install it (macOS `brew install poppler`, Linux `poppler-utils`, Windows `winget install --id oschwartz10612.Poppler`) if you want the agent to read PDF files. On **native Windows**, the agent runs through **Git Bash** (the shell Claude Code uses for its Bash tool) — that's the supported Windows path and supplies the POSIX environment the agent's commands assume; **WSL2** also works if you prefer a full Linux userland.

```bash
# Probe FUNCTIONALLY, never with `command -v`. On macOS /usr/bin/git and
# /usr/bin/python3 are xcode-select shims — one shared 118KB binary hard-linked
# under ~78 tool names — that sit on PATH whether or not the Command Line Tools
# are installed. `command -v git` therefore succeeds on a machine that has no
# git, and the failure only appears later when something tries to use it.
# Verified 2026-08-05: with the developer dir unresolvable, `command -v git`
# passes while `git --version` exits 1.
MISSING=()
bun --version >/dev/null 2>&1 || MISSING+=("bun  — runs the agent's MCP server, hooks, and CLI · https://bun.sh")
git --version >/dev/null 2>&1 || MISSING+=("git  — version-controls your knowledge tree, powers worktrees · https://git-scm.com")
python3 --version >/dev/null 2>&1 || echo "NOTE: python3 not found (optional but recommended — occasionally needed for tooling/interop even though the agent is TypeScript-first)."
uv --version >/dev/null 2>&1 || echo "NOTE: uv not found (recommended — the manual runs Python scripts through 'uv run --with <packages>', a throwaway environment per run, so no Python on this machine gets packages installed: https://docs.astral.sh/uv)."
command -v pdftoppm >/dev/null 2>&1 || echo "NOTE: pdftoppm not found (optional — install poppler so the Read tool can render PDFs: macOS 'brew install poppler', Linux 'poppler-utils', Windows 'winget install --id oschwartz10612.Poppler', then confirm 'pdftoppm -v' in a new terminal)."
command -v gh >/dev/null 2>&1 || echo "NOTE: gh not found (needed ONLY if you activate the GitHub pack at Step 8 — that pack's tools, including the sync code-refresh, shell out to it: macOS 'brew install gh', Windows 'winget install --id GitHub.cli', https://cli.github.com)."
command -v jq >/dev/null 2>&1 || echo "NOTE: jq not found (optional — the wordpress-rest skill pipes JSON through it: macOS 'brew install jq', Windows 'winget install --id jqlang.jq', Linux your package manager)."

# macOS only: name the RIGHT remedy. A failing git on a Mac is almost never a
# missing git download — it's absent Command Line Tools, and the fix is
# `xcode-select --install`, not a trip to git-scm.com.
if [ "$AGENT_PLATFORM" = "macos" ] && ! xcode-select -p >/dev/null 2>&1; then
  echo "XCODE_CLT_MISSING"
fi

# Homebrew is NOT an agent dependency — nothing here ever calls it. It's only the
# install path for gh/poppler on macOS, so it's worth a line just when one of
# those is actually missing and the operator would otherwise hit a second wall.
if [ "$AGENT_PLATFORM" = "macos" ] && ! command -v brew >/dev/null 2>&1; then
  echo "NOTE: Homebrew not found — needed only to install gh/poppler if you want them (https://brew.sh)."
fi
# Without node_modules the plugin's server still starts on Bun's auto-install, but only
# `bun install` runs the postinstall that downloads Chromium for the browser tools.
test -d "<plugin root>/node_modules" || echo "DEPS_MISSING"
printf 'MISSING: %s\n' "${MISSING[@]}"
```

Act on the result **before** anything else:

- **Native Windows (`$AGENT_PLATFORM` = `windows`)** — supported; do **not** stop. Surface a one-line FYI and continue: *"Running on native Windows via Git Bash — the supported Windows path. (Prefer a full Linux userland? WSL2 works too.)"* The OS-specific steps below (timezone probe, external-storage suggestion, security deny-list, the `{{PLATFORM}}` label) already branch on `windows`, so the scaffold is shaped correctly. Two heads-ups worth surfacing once, neither blocking the core setup: a few pack-gated skills assume tools Git Bash lacks (the probe's NOTE lines carry the winget commands), and Claude Code has no OS sandbox on Windows, so the only guard on `.state/secrets/` is the Read-tool deny rule and a shell command can still read it. Say that second one plainly: *"Windows has no sandbox, so a shell command could read the keys in `.state/secrets/`. If you'll store API keys or tokens there, WSL2 gives you the sandbox."*

- **`XCODE_CLT_MISSING`** — the Xcode Command Line Tools aren't installed, which on a Mac is the usual root cause behind a failing `git` (and `python3`). Surface this **instead of** the generic git line when both fired, since `xcode-select --install` fixes it and a git-scm.com download is the wrong advice:

  > 🛑 **Xcode Command Line Tools aren't installed.** On macOS this is what provides `git` and `python3`. Run this, click through the installer (~10 min), then re-run `/agentlayer:init`:
  >
  > ```bash
  > xcode-select --install
  > ```

  **STOP** if `git` was also in `MISSING`. If git resolved from elsewhere (Homebrew, a standalone install) this is informational — mention it once and continue.

- **`MISSING` non-empty** — print the block below verbatim (one line per missing tool) and **STOP**:

  > 🛑 **Missing prerequisites.** The agent can't run until these are installed:
  >
  > `<each MISSING line>`
  >
  > Install them, then re-run `/agentlayer:init` — it's idempotent and picks up where you left off.

- **Under Codex with no `ping` tool** — this folder was never connected, which the setup guide does before the first session, and nothing below works until it is. Hand the operator one line for their own terminal, every path real: `<PLUGIN_ROOT>` is this plugin's folder, `<HOME_DIR>` this one. When `<PLUGIN_ROOT>` is in Codex's own `plugins/cache/`, which Codex deletes at each update, the line first makes the copy agents run from, `<COPY>`, which is `.local/state/agentlayer/plugin` in the operator's user folder:

  ```bash
  ( bun "<PLUGIN_ROOT>/skills/init/scripts/plugin-copy.ts" && bun "<COPY>/skills/init/scripts/home-baseline.ts" --home "<HOME_DIR>" --write && bun "<COPY>/skills/init/scripts/codex-setup.ts" --home "<HOME_DIR>" --write )
  ```

  When it is a clone anywhere else:

  ```bash
  ( cd "<PLUGIN_ROOT>" && bun install && bun skills/init/scripts/home-baseline.ts --home "<HOME_DIR>" --write && bun skills/init/scripts/codex-setup.ts --home "<HOME_DIR>" --write )
  ```

  Say that it downloads about 300 MB the first time, writes this agent's settings into this folder, and is safe to run twice. Then they quit, start Codex here again, trust the folder and the agent's hooks when it asks, and run `$agentlayer:init`. **STOP.**

- **`DEPS_MISSING`** (and `bun` not in `MISSING`) — the plugin's packages were never installed, which is the normal state after `/plugin install` from a marketplace. Say *"Installing the plugin's packages (~150 MB, most of it the browser the web tools use); this can take a few minutes."*, then call `run_upgrade` with `{ install: true, pluginRoot: "<PLUGIN_ROOT>" }`, the real path substituted. It runs `bun install` from the plugin's server, outside the sandbox, which can't write to the plugin folder. On `ok: true`, continue: the relaunch at the end of init loads the installed packages, and the browser tools work from then on. On `ok: false`, or when `run_upgrade` isn't available (the server didn't connect), show its `message` and `stderr` if any, substitute the real plugin root below, and **STOP**:

  > 🛑 **One-time install first** (~150 MB, most of it the browser the web tools use). In a normal terminal, not this session, run:
  >
  > ```bash
  > cd "<PLUGIN_ROOT>" && bun install
  > ```
  >
  > Then `/exit`, relaunch from this folder, and run `/agentlayer:init` again. The relaunch is what connects the plugin's server.

- **Nothing missing** — surface any optional `NOTE`s (if present) as one-line FYIs and continue.

If `ALREADY_INITIALIZED`, `AskUserQuestion` with an explicit enumeration of what re-run does. Surface the full write list so the operator knows what they're agreeing to — Step 0's prior wording understated the destructive surface and operators reasonably trusted it.

> You've already initialized at `<HOME_DIR>`. Re-running will:
>
> ✏️  Overwrite SOUL.md, IDENTITY.md, USER.md, AGENTS.md (operator re-supplies tone/role/name); `.claude/CLAUDE.md` is left in place when it already bridges
> ✓  Preserve `knowledge/memory/index.md` if it has content (compile output safe — Active Threads, Recent Decisions, Learnings)
> ✓  Preserve `knowledge/index.md` if it has content (operator-curated catalog bullets safe)
> ✓  Preserve `knowledge/user/<facet>.md` files that have content (operator-curated facets safe; conflict prompt if Step 5 also synthesises content)
> ✓  Preserve `knowledge/concepts/*.md` (seeded concepts re-materialise only if missing; existing files — including 0-byte tombstones — are never overwritten)
> ✓  Preserve `knowledge/raw/`, `projects/<slug>/` (never touched)
> ⚠️  Reset `projects/TASKS.md` (auto-rebuilds on next task mutation via the `dashboard` tool)
>
> - Abort (recommended)
> - Re-run setup

Default: abort. The preservation guards in Step 7 ([scaffold](scaffold.md)) are what make these claims true — they must match this prompt verbatim.

---

## Step 0b — Host version gate

The plugin is built against the Claude Code and Codex versions in each host's adapter (`floor` in `src/hosts/adapters/claude/host.ts`, `src/hosts/adapters/codex/host.ts`) and bun's in `src/upgrade/hosts.ts`,
with no backwards compatibility. Check before scaffolding anything:

```bash
PLUGIN_ROOT="<plugin root>"
bun "$PLUGIN_ROOT/src/cli.ts" hosts            # add --codex when this session runs under Codex
```

`ok: true` → continue. Otherwise print each `outdated` or required-`absent` host with its `update`
command, tell the operator to update and relaunch, and **stop**; a home scaffolded on an older host
gets settings and hooks the host cannot honour.
