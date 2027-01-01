# shellcheck shell=bash
# The path and the plan: use the agent or develop the plugin, which marketplace or clone, and what each folder must hold. Loaded by ../lib.sh.
# --- The steps every guide shares --------------------------------------------------
# A guide sets AL_OS_NAME and defines os_package and os_after_agents (its own checks once the plugin is in).

# bash 3.2 calls an empty array unbound under set -u, so each expansion of AL_HOMES is guarded.
AL_HOMES=()
AL_NEW_HOME=""
AL_ROOTS=""
AL_FIRST_ROOT=""

al_load_homes() {
  local home
  while IFS= read -r home; do [[ -n $home ]] && AL_HOMES+=("$home"); done <<<"$(al_find_homes)"
}

# --- Use the agent, or develop the plugin ---

# Checking the agents here reads each one's path from its install; a new agent is always asked.
decide_path() {
  local home
  if [[ -z $AL_PATH_CHOICE && -z $AL_NAME && -z $AL_HOME && -z $AL_NEW_AGENT ]]; then
    for home in ${AL_HOMES[@]+"${AL_HOMES[@]}"}; do
      if al_plugin_for_home "$home"; then
        if [[ $AL_PLUGIN_DEV == true ]]; then
          AL_PATH_CHOICE=dev
          [[ -n $AL_CLONE ]] || AL_CLONE=$AL_PLUGIN_ROOT
        else
          AL_PATH_CHOICE=marketplace
        fi
        AL_PATH_FROM_HOME=1
        return
      fi
    done
  fi
  if [[ -z $AL_PATH_CHOICE ]]; then
    al_choose "How will you use AgentLayer?" \
      "Use the agent"$'\t'"the plugin from a marketplace (recommended)" \
      "Develop the plugin"$'\t'"a clone or fork of agentlayer, or of a plugin built on it"
    if [[ $AL_CHOICE == 2 ]]; then AL_PATH_CHOICE=dev; else AL_PATH_CHOICE=marketplace; fi
  fi
  al_done "Path" "$(path_label)"
}

# al_offer <key> <value> <label> <agent>: adds an option to the picker's lists, or names one more agent on the option
# with that key. The key spots duplicates (a folder's real path); the value is what picking it gives (the path shown).
al_offer() {
  local key=$1 value=$2 label=$3 agent=$4 i
  for ((i = 0; i < ${#AL_OFFER_KEYS[@]}; i++)); do
    if [[ ${AL_OFFER_KEYS[i]} == "$key" ]]; then
      [[ -z $agent ]] || AL_OFFER_AGENTS[i]="${AL_OFFER_AGENTS[i]}${AL_OFFER_AGENTS[i]:+, }$agent"
      return 0
    fi
  done
  AL_OFFER_KEYS+=("$key")
  AL_OFFER_VALUES+=("$value")
  AL_OFFER_LABELS+=("$label")
  AL_OFFER_AGENTS+=("$agent")
}

# Asks among the offers (each with the agents that use it) and a last "another" option; AL_CHOICE is 0 for that one.
al_ask_offers() {
  local question=$1 another=$2 labels=() i
  for ((i = 0; i < ${#AL_OFFER_KEYS[@]} && i < 8; i++)); do
    labels+=("${AL_OFFER_LABELS[i]}${AL_OFFER_AGENTS[i]:+ $G_DOT used by ${AL_OFFER_AGENTS[i]}}")
  done
  al_choose "$question" "${labels[@]}" "$another"
  ((AL_CHOICE <= ${#labels[@]})) || AL_CHOICE=0
}

# AL_PICKED: the marketplace a new agent's plugin comes from, as a record of plugin, marketplace name and repository
# (one of the two is known): AgentLayer's, one this machine's agents install from, or another.
al_pick_market() {
  local home key plugin
  AL_PICKED=$(al_record "$AL_PLUGIN" "" "$AL_MARKETPLACE_REPO")
  # Outside the guide the first option is taken unasked, so the agents' marketplaces would be read for nothing.
  [[ $AL_MODE == guide ]] || return 0
  AL_OFFER_KEYS=() AL_OFFER_VALUES=() AL_OFFER_LABELS=() AL_OFFER_AGENTS=()
  key="$AL_PLUGIN@$AL_MARKETPLACE_NAME"
  al_offer "$key" "$key" "$AL_PLUGIN"$'\t'"the AgentLayer marketplace" ""
  for home in ${AL_HOMES[@]+"${AL_HOMES[@]}"}; do
    al_top_plugin "$home"
    if al_claude_plugin_for_home "$home" "$AL_TOP" && [[ $AL_PLUGIN_ENABLED == true && $AL_PLUGIN_DEV != true ]]; then
      key="$AL_TOP@$AL_PLUGIN_SOURCE"
      al_offer "$key" "$key" "$AL_TOP"$'\t'"the $AL_PLUGIN_SOURCE marketplace" "$(basename "$home")"
    fi
  done
  al_ask_offers "Which marketplace does the plugin come from?" "Another marketplace"$'\t'"your team's, or a fork's"
  if ((AL_CHOICE > 1)); then
    key=${AL_OFFER_VALUES[AL_CHOICE - 1]}
    AL_PICKED=$(al_record "${key%@*}" "${key#*@}" "")
  elif ((AL_CHOICE == 0)); then
    while true; do
      al_ask "What's the marketplace's GitHub repository?" "" "owner/repo"
      [[ $AL_REPLY =~ $AL_REPO_PATTERN ]] && break
      al_fail_line "\"$AL_REPLY\" isn't a repository: owner/repo, or an https URL."
    done
    key=$AL_REPLY
    while true; do
      al_ask "Which plugin should it install from there?" "$AL_PLUGIN"
      [[ $AL_REPLY =~ $AL_PLUGIN_PATTERN ]] && break
      al_fail_line "\"$AL_REPLY\" isn't a plugin name: lowercase letters, digits and hyphens."
    done
    AL_PICKED=$(al_record "$AL_REPLY" "" "$key")
  fi
}

# AL_PICKED: a clone or fork for a new agent: the usual folder when it holds one, one this machine's agents run from,
# or another folder, asked for until it holds the plugin. With base, only agentlayer's clones are offered.
al_pick_clone() {
  local want=${1:-} home plugin plugins=() question="Where's the plugin's clone or fork?"
  AL_OFFER_KEYS=() AL_OFFER_VALUES=() AL_OFFER_LABELS=() AL_OFFER_AGENTS=()
  [[ -z $want ]] || question="${2:-It} runs on a clone of $want. Where's yours?"
  if al_is_clone "$AL_DEFAULT_CLONE" "$AL_PLUGIN"; then
    al_offer "$(al_real_path "$AL_DEFAULT_CLONE")" "$AL_DEFAULT_CLONE" "$(al_show_path "$AL_DEFAULT_CLONE")"$'\t'"$AL_PLUGIN" ""
  fi
  # A team agent runs from two clones, its own plugin's and agentlayer's, and either can start a new agent.
  for home in ${AL_HOMES[@]+"${AL_HOMES[@]}"}; do
    plugins=("${want:-$AL_PLUGIN}")
    if [[ -z $want ]]; then
      al_top_plugin "$home"
      [[ $AL_TOP == "$AL_PLUGIN" ]] || plugins=("$AL_TOP" "$AL_PLUGIN")
    fi
    for plugin in "${plugins[@]}"; do
      if al_plugin_for_home "$home" "$plugin" && [[ $AL_PLUGIN_ENABLED == true && $AL_PLUGIN_DEV == true ]]; then
        al_offer "$(al_real_path "$AL_PLUGIN_ROOT")" "$AL_PLUGIN_ROOT" "$(al_show_path "$AL_PLUGIN_ROOT")"$'\t'"$plugin" "$(basename "$home")"
      fi
    done
  done
  if ((${#AL_OFFER_KEYS[@]} > 0)); then
    al_ask_offers "$question" "Another folder"
    if ((AL_CHOICE > 0)); then
      AL_PICKED=${AL_OFFER_VALUES[AL_CHOICE - 1]}
      return 0
    fi
    question="Which folder is it in?"
  elif [[ $AL_MODE != guide ]]; then
    AL_PICKED=$AL_DEFAULT_CLONE
    return 0
  fi
  while true; do
    al_ask "$question" "" "its full path, or one starting with ~"
    if [[ -n $AL_REPLY ]]; then
      AL_PICKED=$(al_expand_home "$AL_REPLY")
      al_is_clone "$AL_PICKED" "$want" && return 0
      al_fail_line "There's no ${want:-plugin} clone or fork at $(al_show_path "$AL_PICKED")."
    fi
  done
}

path_label() {
  if [[ $AL_PATH_CHOICE == dev ]]; then printf 'develop the plugin'; else printf 'use the agent'; fi
}

# --- Packs ---

al_has_pack() { [[ ,$AL_PACKS, == *,$1,* ]]; }

# A new agent is being set up: named or placed by a flag, picked from the menu, or the first on this machine.
al_adding_agent() { [[ -n $AL_NAME || -n $AL_HOME || -n $AL_NEW_AGENT || -z ${AL_HOMES[*]+set} ]]; }

# Only the packs that need something on this machine or an account are asked about; setup offers the rest. They
# belong to setting an agent up, or preparing a machine for one: checking agents already here never asks.
decide_packs() {
  local picked="" tools what
  if [[ -z $AL_PACKS ]] && { [[ $AL_MODE == check ]] || ! { al_adding_agent || [[ $AL_GOAL == prereqs ]]; }; }; then
    AL_PACKS=none
    return 0
  fi
  if [[ -z $AL_PACKS ]]; then
    if [[ $AL_OS_NAME == macOS ]]; then
      tools="ffmpeg, uv and yap"
      what="Timestamped transcripts, screenshots from video, and a summary of what was said and shown."
    else
      tools="ffmpeg and uv"
      what="Transcripts of YouTube links from their captions, and screenshots from video. Transcribing a recording needs a Mac for now."
    fi
    al_choose "Analyze recordings and YouTube links? (the Media pack)"$'\n'"$what" \
      "Yes, get it ready"$'\t'"installs $tools" "No, skip it"
    [[ $AL_CHOICE == 1 ]] && picked=media
    al_choose "Better web search with Perplexity? (the Search pack)"$'\n'"Dated results with snippets, and recency, site and country filters. It needs a Perplexity account with API credits." \
      "Not now"$'\t'"search uses your host's built-in web search" "Yes, set it up"$'\t'"an account and an API key"
    [[ $AL_CHOICE == 2 ]] && picked=${picked:+$picked,}search
    AL_PACKS=${picked:-none}
  fi
  al_done "Packs" "${AL_PACKS//,/, }"
}

# The tools of the packs picked, and only theirs, so a machine is never asked for what it won't use.
al_pack_steps() {
  if al_has_pack media; then
    al_step "ffmpeg" required check_ffmpeg show_ffmpeg
    if declare -F os_media_steps >/dev/null; then os_media_steps; fi
  fi
  al_has_pack search && al_step "Perplexity account" optional check_perplexity show_perplexity
}

# --- The clone (develop the plugin) ---

AL_STEP_CLONE=""
AL_STEP_CLONE_OF=""

check_clone() {
  al_is_clone "$AL_STEP_CLONE" "$AL_STEP_CLONE_OF" && AL_DETAIL=$(al_show_path "$AL_STEP_CLONE") && return 0
  AL_DETAIL="no ${AL_STEP_CLONE_OF:+$AL_STEP_CLONE_OF }clone at $(al_show_path "$AL_STEP_CLONE")"
  return 1
}

show_clone() {
  al_para "Put your clone or fork of ${AL_STEP_CLONE_OF:-the plugin} in $(al_show_path "$AL_STEP_CLONE"), or run the guide again and pick the folder it's in."
}

# al_clone_step <title> <folder> [plugin]: the folder must hold a clone or fork (of that plugin, when one is named).
al_clone_step() {
  AL_STEP_CLONE=$2 AL_STEP_CLONE_OF=${3:-}
  al_step "$1" required check_clone show_clone || finish
}

# --- The plan ---

# What an agent's folder must hold, one record that every check and shown command reads:
#   plugin · source (marketplace; empty: any but a dev one) · repo (to add, when source isn't known) · clone (dev
#   folder; empty: a marketplace) · base · base clone (where agentlayer comes from) · strict (a mismatch fails)
AL_CHOSEN=""
AL_PLAN=""

# AL_CHOSEN, settled once: picked or flagged for a new agent, or for agents being checked the path read from the first.
al_resolve_source() {
  local plugin source repo base="" base_clone="" strict=1
  if [[ -n $AL_PATH_FROM_HOME ]]; then
    # A path read from a home means the agents here are being checked, so a passing clone stays off the list.
    AL_QUIET=1 strict=""
  fi
  if [[ $AL_PATH_CHOICE != dev ]]; then
    if [[ -n $AL_PATH_FROM_HOME || -n $AL_SOURCE_GIVEN ]]; then
      AL_PICKED=$(al_record "${AL_TEAM:-$AL_PLUGIN}" "" "${AL_MARKETPLACE:-$AL_MARKETPLACE_REPO}")
    elif [[ $AL_HOST == codex ]]; then
      # Codex keeps one marketplace for every folder, so there are no agents' own to choose among.
      AL_PICKED=$(al_record "$AL_PLUGIN" "" "$AL_MARKETPLACE_REPO")
    else
      al_pick_market
    fi
    IFS=$AL_SEP read -r plugin source repo <<<"$AL_PICKED"
    AL_CHOSEN=$(al_record "$plugin" "$source" "$repo" "" "$source" "" "$strict")
    return 0
  fi
  if [[ -z $AL_CLONE ]]; then
    al_pick_clone
    AL_CLONE=$AL_PICKED
  fi
  AL_CLONE=$(al_expand_home "$AL_CLONE")
  al_clone_step "Your clone" "$AL_CLONE"
  IFS=$AL_SEP read -r plugin source base <<<"$(al_read_clone "$AL_CLONE")"
  if [[ -z $AL_PATH_FROM_HOME ]]; then
    if [[ -n $AL_TEAM && $plugin != "$AL_TEAM" ]]; then
      al_fail_line "$(al_show_path "$AL_CLONE") is a clone of ${plugin:-another plugin}, not $AL_TEAM."
      exit 1
    fi
    if [[ -z $base ]]; then
      al_fail_line "$(al_show_path "$AL_CLONE") holds ${plugin:-a plugin} that isn't built on $AL_PLUGIN: its dev marketplace doesn't list $AL_PLUGIN as a dependency."
      exit 1
    fi
    if [[ $plugin != "$AL_PLUGIN" && $AL_HOST == codex ]]; then
      al_fail_line "$plugin is a team's plugin, which runs in Claude Code for now. Run the guide again and choose it."
      exit 1
    fi
    if [[ $plugin != "$AL_PLUGIN" && $base == "$AL_DEV_MARKETPLACE" ]]; then
      al_pick_clone "$AL_PLUGIN" "$plugin"
      base_clone=$AL_PICKED
      al_clone_step "Your $AL_PLUGIN clone" "$base_clone" "$AL_PLUGIN"
    fi
  fi
  AL_CHOSEN=$(al_record "$plugin" "$source" "" "$AL_CLONE" "$base" "$base_clone" "$strict")
}

# AL_PLAN for one agent's folder: a new agent's is the one chosen. An agent being checked is held to what it installed
# itself, from wherever it came; with nothing installed, to the path read from the agents here.
al_plan_for() {
  local clone=""
  AL_PLAN=$AL_CHOSEN
  [[ -n $AL_PATH_FROM_HOME ]] || return 0
  al_top_plugin "$1"
  al_plugin_for_home "$1" "$AL_TOP" || return 0
  [[ $AL_PLUGIN_DEV != true ]] || clone=$AL_PLUGIN_ROOT
  AL_PLAN=$(al_record "$AL_TOP" "$AL_PLUGIN_SOURCE" "" "$clone" "$AL_PLUGIN_RUNS_ON" "" "")
}
# agentlayer:end
