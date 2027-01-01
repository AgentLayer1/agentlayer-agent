# shellcheck shell=bash
# Homes and the plugin, read-only: which folders are agents, and which copy of the plugin each one loads. Loaded by ../lib.sh.
# --- Homes and the plugin (read-only) ------------------------------------------------

al_home_plugin() {
  local version="$1/.state/version.json"
  [[ -f $version ]] || return 1
  sed -n 's/.*"plugin"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$version" | head -n 1
}

al_is_home() {
  [[ "$(al_home_plugin "$1")" == "$AL_PLUGIN" ]]
}

# This plugin's homes in the agents folder, one per line.
al_find_homes() {
  local dir
  [[ -d $AL_AGENTS_DIR ]] || return 0
  for dir in "$AL_AGENTS_DIR"/*/; do
    dir=${dir%/}
    [[ -d $dir ]] && al_is_home "$dir" && printf '%s\n' "$dir"
  done
  return 0
}

al_expand_home() {
  case "$1" in
    "~") printf '%s' "$HOME" ;;
    "~/"*) printf '%s' "$HOME/${1#\~/}" ;;
    /*) printf '%s' "$1" ;;
    *) printf '%s' "$PWD/$1" ;;
  esac
}

al_nearest_dir() {
  local dir=$1
  while [[ ! -d $dir ]]; do dir=$(dirname "$dir"); done
  printf '%s' "$dir"
}

# Why a folder can't hold a new agent, or nothing when it can.
al_folder_problem() {
  local target=$1 dir plugin
  case "/$target/" in
    */../* | */./*) printf 'Give the folder as a plain path, without . or ..'; return ;;
  esac
  dir=$HOME
  while true; do
    if [[ $target -ef $dir ]]; then
      printf '%s is your home folder, or above it. An agent needs a folder of its own.' "$target"
      return
    fi
    [[ $dir == / ]] && break
    dir=$(dirname "$dir")
  done
  plugin=$(al_home_plugin "$target")
  if [[ -n $plugin && $plugin != "$AL_PLUGIN" ]]; then
    printf '%s is a home another plugin made. Open it with that plugin and run its move command, which copies it to a new folder for this one.' "$target"
    return
  fi
  dir=$(dirname "$target")
  while true; do
    if [[ -f $dir/SOUL.md || -f $dir/.state/version.json ]]; then
      printf '%s is inside another agent'"'"'s home (%s). An agent'"'"'s home is a folder of its own.' "$target" "$dir"
      return
    fi
    [[ $dir == / ]] && break
    dir=$(dirname "$dir")
  done
  if [[ -z $plugin && -f $target/SOUL.md ]]; then
    printf '%s already holds an agent this guide didn'"'"'t set up (it has a SOUL.md).' "$target"
    return
  fi
  if git -C "$(al_nearest_dir "$target")" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    printf '%s is inside a git repository. An agent'"'"'s home is a folder of its own.' "$target"
  fi
}

# A pinned AGENT_HOME makes the agent's app use that home wherever it starts, so a pin at any other folder than
# this agent's sends it to the wrong brain. A pin at this agent's own folder is fine.
al_pin_problem() {
  local pin=${AGENT_HOME:-} settings="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json" where="in your shell"
  if [[ -z $pin && -f $settings && $(al_host_of "$1") == claude ]]; then
    pin=$(sed -n 's/.*"AGENT_HOME"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$settings" | head -n 1)
    where="in your Claude Code settings"
  fi
  [[ -n $pin ]] || return 0
  pin=${pin/#\~/$HOME}
  [[ -d $1 && "$(cd "$pin" 2>/dev/null && pwd -P)" == "$(cd "$1" && pwd -P)" ]] && return 0
  printf 'AGENT_HOME is set to %s %s, so your agent would use that home instead of %s. Remove the pin, then run the guide again.' "$pin" "$where" "$1"
}

# A folder holding only what the guide's own steps put there, from a run that stopped after them, counts as empty.
al_folder_has_files() {
  [[ -d $1 ]] && [[ -n "$(ls -A "$1" | grep -vxF -e .claude -e .codex -e .state -e .gitignore || true)" ]]
}

# Fields are split on the unit separator, not a tab: read collapses empty tab-separated fields.
AL_SEP=$'\x1f'

# Claude Code's plugin list, one line per copy of a plugin: folder ("*" for a user-wide one), plugin, marketplace,
# plugin folder, enabled, scope, dev (it runs from a folder, not the cache), and the marketplace of the agentlayer it
# runs on (empty for a plugin not built on agentlayer). It's read from inside the home, since "enabled" is reported for the folder the command runs in; read once
# per home, and again only after a step the user acted on.
AL_LISTING=""
AL_LISTING_FOR=""
al_plugin_listing() {
  [[ -n $AL_LISTING && $AL_LISTING_FOR == "$1" ]] && return 0
  AL_LISTING_FOR=$1
  AL_LISTING=$(cd "$1" 2>/dev/null && claude plugin list --json </dev/null 2>/dev/null | AL_BASE="$AL_PLUGIN" bun -e '
    const { readFileSync, realpathSync } = require("node:fs");
    const { join } = require("node:path");
    const base = process.env.AL_BASE;
    const real = (path) => { try { return realpathSync(path); } catch { return path; } };
    const manifest = (root) => { try { return JSON.parse(readFileSync(join(root, ".claude-plugin", "marketplace.json"), "utf8")); } catch { return undefined; } };
    const dependency = (item) => (typeof item === "string" ? { name: item.split("@")[0], marketplace: item.split("@")[1] } : item);
    const baseDependency = (entry) => (entry?.dependencies ?? []).map(dependency).find((item) => item?.name === base);
    const copies = JSON.parse(await Bun.stdin.text()).map((entry) => ({
      folder: entry.scope === "user" ? "*" : real(entry.projectPath ?? ""),
      plugin: String(entry.id).split("@")[0],
      market: String(entry.id).split("@")[1] ?? "",
      root: entry.readFromFolder ?? entry.installPath ?? "",
      enabled: entry.enabled !== false,
      scope: entry.scope ?? "local",
      dev: Boolean(entry.readFromFolder)
    }));
    const sameMarket = (copy) => copies.some((other) => other.plugin === base && other.folder === copy.folder && other.market === copy.market);
    const runsOn = (copy) => {
      if (copy.plugin === base) {
        return copy.market;
      }
      if (copy.dev) {
        const needs = baseDependency(manifest(copy.root)?.plugins?.find((item) => item.name === copy.plugin));
        return needs ? needs.marketplace ?? copy.market : "";
      }
      // The cache holds no catalog to read, so a marketplace install is matched by its neighbour: a team catalog lists
      // agentlayer beside its own plugin.
      return sameMarket(copy) ? copy.market : "";
    };
    copies.forEach((copy) => console.log([copy.folder, copy.plugin, copy.market, copy.root, copy.enabled, copy.scope, copy.dev, runsOn(copy)].join("\x1f")));
  ' 2>/dev/null)
  AL_LISTING=${AL_LISTING:-none}
}

# al_plugin_for_home <home> [plugin] [marketplace]: sets AL_PLUGIN_SOURCE (its marketplace), AL_PLUGIN_ROOT,
# AL_PLUGIN_ENABLED, AL_PLUGIN_SCOPE, AL_PLUGIN_DEV and AL_PLUGIN_RUNS_ON for a plugin (agentlayer unless named, from
# that marketplace when one is named) in a home: Codex's for an agent that runs there, else the home's own, else a
# user-wide one.
al_plugin_for_home() {
  if [[ ${2:-$AL_PLUGIN} == "$AL_PLUGIN" ]] && al_codex_wired "$1" && [[ $(al_host_of "$1") == codex ]]; then
    al_codex_as_plugin
  else
    al_claude_plugin_for_home "$@"
  fi
}

al_claude_plugin_for_home() {
  local here folder plugin market root enabled scope dev runs_on found="" fallback="" want=${2:-$AL_PLUGIN} from=${3:-}
  AL_PLUGIN_SOURCE="" AL_PLUGIN_ROOT="" AL_PLUGIN_ENABLED="" AL_PLUGIN_SCOPE="" AL_PLUGIN_DEV="" AL_PLUGIN_RUNS_ON=""
  here=$(cd "$1" 2>/dev/null && pwd -P) || return 1
  command -v claude >/dev/null 2>&1 || return 1
  al_plugin_listing "$here"
  while IFS=$AL_SEP read -r folder plugin market root enabled scope dev runs_on; do
    if [[ $plugin == "$want" && (-z $from || $market == "$from") ]]; then
      [[ $folder == "*" && -z $fallback ]] && fallback="$market$AL_SEP$root$AL_SEP$enabled$AL_SEP$scope$AL_SEP$dev$AL_SEP$runs_on"
      [[ $folder == "$here" && -z $found ]] && found="$market$AL_SEP$root$AL_SEP$enabled$AL_SEP$scope$AL_SEP$dev$AL_SEP$runs_on"
    fi
  done <<<"$AL_LISTING"
  found=${found:-$fallback}
  [[ -n $found ]] || return 1
  IFS=$AL_SEP read -r AL_PLUGIN_SOURCE AL_PLUGIN_ROOT AL_PLUGIN_ENABLED AL_PLUGIN_SCOPE AL_PLUGIN_DEV AL_PLUGIN_RUNS_ON <<<"$found"
}

# AL_TOP: the plugin a home installs itself, the one built on agentlayer when it has one (turned on or not, so a team
# plugin switched off is still the one checked), else agentlayer.
al_top_plugin() {
  local here folder plugin market root enabled scope dev runs_on
  AL_TOP=$AL_PLUGIN
  here=$(cd "$1" 2>/dev/null && pwd -P) || return 0
  al_plugin_listing "$here"
  while IFS=$AL_SEP read -r folder plugin market root enabled scope dev runs_on; do
    [[ $folder == "$here" && $plugin != "$AL_PLUGIN" && -n $runs_on ]] && AL_TOP=$plugin
  done <<<"$AL_LISTING"
  return 0
}

# A plugin's checkout: any plugin, or the one named.
al_is_clone() {
  [[ -f $1/.claude-plugin/plugin.json ]] || return 1
  [[ -z ${2:-} ]] || grep -q "\"name\"[[:space:]]*:[[:space:]]*\"$2\"" "$1/.claude-plugin/plugin.json"
}

al_real_path() {
  (cd "$1" 2>/dev/null && pwd -P) || printf '%s' "$1"
}

al_same_folder() {
  [[ -n $1 && -n $2 && "$(al_real_path "$1")" == "$(al_real_path "$2")" ]]
}

# Joins its arguments into one record, split again with IFS=$AL_SEP read.
al_record() {
  local IFS=$AL_SEP
  printf '%s' "$*"
}

# What a clone is, as a record: its plugin, its dev marketplace, and the marketplace the agentlayer it runs on comes
# from (empty: not a plugin built on agentlayer).
al_read_clone() {
  local fields plugin source base
  fields=$(AL_DIR="$1" AL_BASE="$AL_PLUGIN" bun -e '
    const { readFileSync } = require("node:fs");
    const { join } = require("node:path");
    const base = process.env.AL_BASE;
    const json = (file) => { try { return JSON.parse(readFileSync(join(process.env.AL_DIR, ".claude-plugin", file), "utf8")); } catch { return undefined; } };
    const plugin = json("plugin.json")?.name ?? "";
    const market = json("marketplace.json");
    const entry = market?.plugins?.find((item) => item.name === plugin);
    const dependency = (item) => (typeof item === "string" ? { name: item.split("@")[0], marketplace: item.split("@")[1] } : item);
    const needs = (entry?.dependencies ?? []).map(dependency).find((item) => item?.name === base);
    const from = needs ? needs.marketplace ?? market?.name ?? "" : "";
    console.log([plugin, market?.name ?? "", from].join("\x1f"));
  ' 2>/dev/null </dev/null)
  IFS=$AL_SEP read -r plugin source base <<<"$fields"
  # agentlayer's own checkout always carries its dev marketplace; a fork that dropped it still installs from one.
  if [[ $plugin == "$AL_PLUGIN" ]]; then
    source=${source:-$AL_DEV_MARKETPLACE}
    base=$source
  fi
  al_record "$plugin" "$source" "$base"
}

# Playwright writes this marker last, so a browser folder without it is an interrupted download.
al_browser_ready() {
  local browser
  for browser in "$1"-*; do
    [[ -f $browser/INSTALLATION_COMPLETE ]] && return 0
  done
  return 1
}

# The packages, Chromium, and the headless shell the web tools launch, which downloads separately after it.
al_packages_ready() {
  local browsers="$1/node_modules/playwright-core/.local-browsers"
  [[ -d $1/node_modules ]] && al_browser_ready "$browsers/chromium" && al_browser_ready "$browsers/chromium_headless_shell"
}
# agentlayer:end
