# shellcheck shell=bash
# Codex: which app runs an agent, and what one that runs in Codex needs. Loaded by ../lib.sh.
# --- Which app runs the agent ---

# The apps the steps ask for, spaced: the new agent's, or those the agents here run in.
AL_NEEDS=""
# The one copy every agent runs where Codex has the plugin from a marketplace (src/upgrade/plugin-copy.ts).
AL_CODEX_COPY="$HOME/.local/state/$AL_PLUGIN/plugin"

al_host_label() {
  if [[ $1 == codex ]]; then printf 'Codex'; else printf 'Claude Code'; fi
}

al_codex_wired() { [[ -f $1/.codex/hooks.json ]]; }

# What runs an agent: the app picked for the one being set up; for one that's here, Claude Code until it is wired for
# Codex, then the app saved for its sessions, else Claude Code when it loads the plugin there.
al_host_of() {
  if [[ $1 == "$AL_NEW_HOME" ]]; then
    printf '%s' "$AL_HOST"
  elif ! al_codex_wired "$1"; then
    printf 'claude'
  elif grep -q '"sessions"[[:space:]]*:[[:space:]]*"codex"' "$1/.state/ledger/host.json" 2>/dev/null; then
    printf 'codex'
  elif al_claude_plugin_for_home "$1"; then
    printf 'claude'
  else
    printf 'codex'
  fi
}

# The agents here the run is about: the one a flag names, else all of them unless it adds one.
al_checked_homes() {
  local named=""
  if [[ -n $AL_HOME ]]; then named=$(al_expand_home "$AL_HOME"); elif [[ -n $AL_NAME ]]; then named="$AL_AGENTS_DIR/$AL_NAME"; fi
  if [[ -n $named ]] && al_is_home "$named"; then
    printf '%s\n' "$named"
  elif [[ $AL_GOAL != prereqs ]] && ! al_adding_agent; then
    printf '%s\n' "${AL_HOMES[@]}"
  fi
}

# One app is enough. With both installed, or neither, the new agent's is asked for; the other can be added later. Agents
# already here keep the one each runs in, whatever a flag says.
decide_host() {
  local home host has_claude="" has_codex="" homes
  al_refresh_path
  homes=$(al_checked_homes)
  if [[ -n $homes ]]; then
    while IFS= read -r home; do
      host=$(al_host_of "$home")
      [[ " $AL_NEEDS " == *" $host "* ]] || AL_NEEDS="$AL_NEEDS${AL_NEEDS:+ }$host"
    done <<<"$homes"
    AL_HOST=""
    [[ $AL_NEEDS == *" "* ]] || AL_HOST=$AL_NEEDS
    return 0
  fi
  if [[ -z $AL_HOST ]]; then
    command -v claude >/dev/null 2>&1 && has_claude=1
    command -v codex >/dev/null 2>&1 && has_codex=1
    if [[ -n $has_claude && -z $has_codex ]]; then
      AL_HOST=claude
    elif [[ -n $has_codex && -z $has_claude ]]; then
      AL_HOST=codex
    else
      al_choose "Which app will run your agent?"$'\n'"One is enough, on the plan you already pay for. The agent can use the other later." \
        "Claude Code"$'\t'"with a Claude plan" \
        "Codex"$'\t'"with a ChatGPT plan"
      if [[ $AL_CHOICE == 2 ]]; then AL_HOST=codex; else AL_HOST=claude; fi
    fi
  fi
  AL_NEEDS=$AL_HOST
  al_done "Runs in" "$(al_host_label "$AL_HOST")"
}

al_host_steps() {
  [[ " $AL_NEEDS " != *" claude "* ]] || al_step "Claude Code" required check_claude show_claude
  [[ " $AL_NEEDS " != *" codex "* ]] || al_step "Codex" required check_codex show_codex
}

check_codex() { al_tool_check codex "$AL_MIN_CODEX"; }

show_codex() {
  if [[ $AL_DETAIL == *" is older than "* ]]; then
    al_para "The plugin needs Codex $AL_MIN_CODEX or later."
    al_box "$(al_tool_path codex) update"
  else
    al_para "Codex is where the agent runs. Follow the $AL_OS_NAME install on its page, then start it once and sign in with your ChatGPT account."
    al_link https://developers.openai.com/codex/cli
  fi
}

# --- The plugin in Codex (read-only) ---

# The operator's own Codex config says which copy is installed, never a file in an agent's folder. Sets AL_CODEX_MARKET,
# AL_CODEX_REPO (where that marketplace comes from), AL_CODEX_CLONE (its plugin folder, when it's a folder on this
# machine), AL_CODEX_CACHE (Codex's own copy), AL_CODEX_VERSION, AL_CODEX_ENABLED, and AL_CODEX_EXTRA, other copies
# turned on, spaced. AL_CODEX_MARKETS lists every marketplace Codex knows, a name and its source a line. False
# when Codex has no copy.
al_codex_plugin() {
  local found
  found=$(AL_DIR="${CODEX_HOME:-$HOME/.codex}" AL_BASE="$AL_PLUGIN" bun -e '
    const { readFileSync, readdirSync } = require("node:fs");
    const { join, resolve } = require("node:path");
    const { AL_DIR: dir, AL_BASE: base } = process.env;
    const config = Bun.TOML.parse(readFileSync(join(dir, "config.toml"), "utf8"));
    const copies = Object.entries(config.plugins ?? {})
      .filter(([id]) => id.startsWith(`${base}@`))
      .map(([id, entry]) => ({ market: id.slice(base.length + 1), enabled: entry?.enabled !== false }))
      .sort((one, other) => Number(other.enabled) - Number(one.enabled));
    const markets = Object.entries(config.marketplaces ?? {}).map(([name, from]) => [name, from.source ?? ""].join("\x1f"));
    const [copy] = copies;
    if (!copy) { console.log(["", ...markets].join("\n")); process.exit(0); }
    const from = config.marketplaces?.[copy.market] ?? {};
    const json = (path) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; } };
    const entry = from.source_type === "local"
      ? json(join(from.source, ".agents", "plugins", "marketplace.json"))?.plugins?.find((item) => item.name === base)
      : undefined;
    const clone = from.source_type === "local" ? resolve(from.source, entry?.source?.path ?? ".") : "";
    const cache = join(dir, "plugins", "cache", copy.market, base);
    const versions = (() => { try { return readdirSync(cache); } catch { return []; } })()
      .sort((one, other) => one.localeCompare(other, "en", { numeric: true }));
    const version = versions.at(-1) ?? "";
    const extra = copies.slice(1).filter((item) => item.enabled).map((item) => item.market).join(" ");
    const fields = [copy.market, from.source ?? "", clone, version && join(cache, version), version, copy.enabled, extra];
    console.log([fields.join("\x1f"), ...markets].join("\n"));
  ' 2>/dev/null </dev/null) || found=""
  AL_CODEX_MARKETS=""
  [[ $found != *$'\n'* ]] || AL_CODEX_MARKETS=${found#*$'\n'}
  IFS=$AL_SEP read -r AL_CODEX_MARKET AL_CODEX_REPO AL_CODEX_CLONE AL_CODEX_CACHE AL_CODEX_VERSION AL_CODEX_ENABLED AL_CODEX_EXTRA <<<"${found%%$'\n'*}"
  [[ -n $AL_CODEX_MARKET ]]
}

# The same facts under the names every step reads, for an agent that runs in Codex. Its code is a clone, or the fixed copy.
al_codex_as_plugin() {
  al_codex_plugin || return 1
  AL_PLUGIN_SOURCE=$AL_CODEX_MARKET AL_PLUGIN_ENABLED=$AL_CODEX_ENABLED AL_PLUGIN_SCOPE=user
  AL_PLUGIN_RUNS_ON=$AL_CODEX_MARKET
  if [[ -n $AL_CODEX_CLONE ]]; then
    AL_PLUGIN_DEV=true AL_PLUGIN_ROOT=$AL_CODEX_CLONE
  else
    AL_PLUGIN_DEV=false AL_PLUGIN_ROOT=$AL_CODEX_COPY
  fi
}

# An agent with a Codex account of its own: one of the account records names its folder (templates/shell/agent.sh).
al_codex_account() {
  local record
  for record in "$HOME/.local/state/$AL_PLUGIN"/*.codex/agent-home; do
    [[ -f $record ]] && grep -qxF -- "$(al_real_path "$1")" "$record" && return 0
  done
  return 1
}

# --- The steps of an agent that runs in Codex ---

# al_same_repo <config's source> <owner/repo or URL>: Codex records a GitHub marketplace by its full address.
al_same_repo() {
  local have=${1%.git} want=${2%.git}
  have=$(printf '%s' "${have#https://github.com/}" | tr '[:upper:]' '[:lower:]')
  want=$(printf '%s' "${want#https://github.com/}" | tr '[:upper:]' '[:lower:]')
  [[ $have == "$want" ]]
}

check_codex_plugin() {
  local plugin source repo clone base base_clone strict
  IFS=$AL_SEP read -r plugin source repo clone base base_clone strict <<<"$AL_CHOSEN"
  if ! al_codex_as_plugin; then
    AL_DETAIL="not installed in Codex"
    return 1
  fi
  if [[ -n $AL_CODEX_CLONE ]]; then
    AL_DETAIL="dev install from $(al_show_path "$AL_CODEX_CLONE")"
  else
    AL_DETAIL="from the $AL_CODEX_MARKET marketplace"
  fi
  if [[ -n $strict && -n $clone ]] && ! al_same_folder "$AL_CODEX_CLONE" "$clone"; then
    AL_DETAIL="$AL_DETAIL, not your clone"
    return 1
  fi
  if [[ -n $strict && -z $clone ]] && { [[ -n $AL_CODEX_CLONE ]] || { [[ -n $repo ]] && ! al_same_repo "$AL_CODEX_REPO" "$repo"; }; }; then
    AL_DETAIL="$AL_DETAIL, not the marketplace you picked"
    return 1
  fi
  if [[ $AL_CODEX_ENABLED != true ]]; then
    AL_DETAIL="$AL_DETAIL, but turned off"
    return 1
  fi
  if [[ -z $AL_CODEX_CLONE && -z $AL_CODEX_VERSION ]]; then
    AL_DETAIL="$AL_DETAIL, but not fetched yet"
    return 1
  fi
  # The next step runs this from Codex's copy; a release before it can't make the fixed one.
  if [[ -z $AL_CODEX_CLONE && ! -f $AL_CODEX_CACHE/skills/init/scripts/codex-connect.ts ]]; then
    AL_DETAIL="$AL_DETAIL, but $AL_CODEX_VERSION is too old"
    return 1
  fi
  if [[ -n $AL_CODEX_EXTRA ]]; then
    AL_DETAIL="$AL_DETAIL, beside a second copy"
    return 1
  fi
}

show_codex_plugin() {
  local plugin source repo clone base base_clone strict codex extra lines=()
  IFS=$AL_SEP read -r plugin source repo clone base base_clone strict <<<"$AL_CHOSEN"
  codex=$(al_tool_path codex)
  if [[ $AL_DETAIL == *"beside a second copy" ]]; then
    al_para "Codex has more than one copy of the plugin turned on, and each would load. Every agent here that runs in Codex shares this, so keep the one you picked and take the rest out:"
    for extra in $AL_CODEX_EXTRA; do lines+=("$codex plugin remove $AL_PLUGIN@$extra"); done
    al_box "${lines[@]}"
    return
  fi
  if [[ $AL_DETAIL == *"but turned off" || $AL_DETAIL == *"but not fetched yet" ]]; then
    al_para "Codex knows the plugin but can't load it yet. This fetches it and turns it on:"
    al_box "$codex plugin add $AL_PLUGIN@$AL_CODEX_MARKET"
    return
  fi
  if [[ $AL_DETAIL == *"is too old" ]]; then
    al_para "Codex updates plugins by itself, and hasn't fetched the version this guide needs. This fetches it now:"
    al_box "$codex plugin marketplace upgrade $AL_CODEX_MARKET" "$codex plugin add $AL_PLUGIN@$AL_CODEX_MARKET"
    return
  fi
  if [[ -n $AL_CODEX_MARKET ]]; then
    al_para "Codex has the plugin from somewhere else. Codex installs a plugin for every folder, so this changes it for each agent here that runs in Codex. The first line takes the old one out."
    lines+=("$codex plugin remove $AL_PLUGIN@$AL_CODEX_MARKET")
  else
    al_para "This adds the plugin to Codex. Codex installs a plugin for every folder, but it only acts as an agent in a folder that is one."
  fi
  if [[ -n $clone ]]; then
    al_codex_free_name "$source" "$clone"
    lines+=("$codex plugin marketplace add $(al_show_path "$clone")" "$codex plugin add $AL_PLUGIN@$source")
  elif [[ $repo == "$AL_MARKETPLACE_REPO" || -z $repo ]]; then
    al_codex_free_name "$AL_MARKETPLACE_NAME" "$AL_MARKETPLACE_REPO"
    lines+=("$codex plugin marketplace add $AL_MARKETPLACE_REPO" "$codex plugin add $AL_PLUGIN@$AL_MARKETPLACE_NAME")
  else
    al_codex_market_named "$repo"
    if [[ -n $AL_CODEX_NAMED ]]; then
      lines+=("$codex plugin add $AL_PLUGIN@$AL_CODEX_NAMED")
    else
      al_note "Run this, then press Enter: the next line needs the name Codex gives that marketplace."
      [[ -z $AL_CODEX_MARKETS ]] || al_note "If Codex says the name is taken, take the old one out first: $codex plugin marketplace remove and that name."
      lines+=("$codex plugin marketplace add $(al_show_path "$repo")")
    fi
  fi
  al_box "${lines[@]}"
}

# Codex adds no marketplace under a name it has from somewhere else, so that one is taken out first. Adds to the
# caller's lines.
al_codex_free_name() {
  local name source
  while IFS=$AL_SEP read -r name source; do
    [[ $name != "$1" ]] || al_same_repo "$source" "$2" || al_same_folder "$source" "$2" ||
      lines+=("$codex plugin marketplace remove $name")
  done <<<"$AL_CODEX_MARKETS"
}

# AL_CODEX_NAMED: what Codex calls the marketplace at a repository, once it has been added.
al_codex_market_named() {
  local name source
  AL_CODEX_NAMED=""
  while IFS=$AL_SEP read -r name source; do
    [[ -n $name ]] && al_same_repo "$source" "$1" && AL_CODEX_NAMED=$name
  done <<<"$AL_CODEX_MARKETS"
}

# The marketplace the copy names as its own, when it isn't the one Codex has the plugin from now.
al_codex_copy_elsewhere() {
  local from
  from=$(sed -n 's/.*"marketplace"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$AL_CODEX_COPY/.codex-marketplace.json" 2>/dev/null | head -n 1)
  [[ $from != "$AL_CODEX_MARKET" ]] && printf '%s' "${from:+the }${from:-an unknown} marketplace"
}

check_codex_copy() {
  local version from
  if [[ ! -d $AL_CODEX_COPY ]]; then
    AL_DETAIL="not made yet"
    return 1
  fi
  if from=$(al_codex_copy_elsewhere); then
    AL_DETAIL="from $from, and Codex has the plugin from $AL_CODEX_MARKET"
    return 1
  fi
  version=$(al_plugin_version "$AL_CODEX_COPY")
  # A new agent's first session reads Codex's newest skills, so its copy is that version; one already here moves to it
  # with its own upgrade.
  if [[ -z $version ]] || { [[ -n $AL_NEW_HOME ]] && ! al_version_ge "$version" "$AL_CODEX_VERSION"; }; then
    AL_DETAIL="still ${version:-unreadable}, and Codex has $AL_CODEX_VERSION"
    return 1
  fi
  if ! al_packages_ready "$AL_CODEX_COPY"; then
    AL_DETAIL="$version, but its packages aren't installed"
    return 1
  fi
  AL_DETAIL=$version
}

show_codex_copy() {
  al_para "Codex updates plugins by itself and deletes the old folder, even while an agent is using it. So your agents run from a copy that stays put, which only an upgrade changes. This makes it, with its packages and the browser the web tools use: about 300 MB the first time."
  local flag=""
  [[ -d $AL_CODEX_COPY ]] && al_codex_copy_elsewhere >/dev/null && flag=" --switch"
  al_box "$(al_tool_path bun) $(al_show_path "$AL_CODEX_CACHE/skills/init/scripts/codex-connect.ts")$flag"
}

check_codex_wiring() {
  if [[ ! -f $AL_TARGET/.claude/settings.json ]] || ! al_codex_wired "$AL_TARGET"; then
    AL_DETAIL="not connected yet"
    return 1
  fi
  if ! grep -qF -- "$AL_ROOT/src/cli.ts" "$AL_TARGET/.codex/hooks.json" ||
    ! grep -qF -- "$AL_ROOT/src/server.ts" "$AL_TARGET/.codex/config.toml" 2>/dev/null; then
    AL_DETAIL="only partly connected, or to another copy of the plugin"
    return 1
  fi
}

show_codex_wiring() {
  al_para "This writes the agent's settings into its folder: what it may run, read and reach, and the plugin's tools and hooks for Codex. It prints what it wrote, and the line that puts anything back."
  al_box "$(al_tool_path bun) $(al_show_path "$AL_ROOT/skills/init/scripts/codex-connect.ts") --home $(al_show_path "$AL_TARGET")"
}

codex_steps_for() {
  AL_TARGET=$1
  al_step "Plugin for $(basename "$1")" required check_codex_plugin show_codex_plugin || return 0
  AL_ROOT=$AL_PLUGIN_ROOT
  AL_FIRST_ROOT=${AL_FIRST_ROOT:-$AL_ROOT}
  if [[ $AL_ROOTS != *"|$AL_ROOT|"* ]]; then
    AL_ROOTS="$AL_ROOTS|$AL_ROOT|"
    if [[ -n $AL_CODEX_CLONE ]]; then
      al_step "Packages" required check_packages show_packages || return 0
    else
      al_step "The plugin's fixed copy" required check_codex_copy show_codex_copy || return 0
    fi
  fi
  al_step "Codex connection for $(basename "$1")" required check_codex_wiring show_codex_wiring || true
}
# agentlayer:end
