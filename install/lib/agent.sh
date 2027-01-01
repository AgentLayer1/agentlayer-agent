# shellcheck shell=bash
# The agent's own steps: its folder, the plugin, the packages, the agents table, and how to start. Loaded by ../lib.sh.
# --- The agent's folder ---

AL_TARGET=""

check_folder() {
  [[ -d $AL_TARGET ]] && AL_DETAIL=$(al_show_path "$AL_TARGET") && return 0
  AL_DETAIL="not created yet"
  return 1
}

show_folder() {
  al_para "The agent's home, where everything it knows is kept as plain files."
  al_box "mkdir -p $(al_show_path "$AL_TARGET")"
}

choose_new_home() {
  local problem default=$AL_DEFAULT_NAME
  if [[ -n $AL_HOME ]]; then
    AL_NEW_HOME=$(al_expand_home "$AL_HOME")
  else
    if [[ -z $AL_NAME ]]; then
      al_is_home "$AL_AGENTS_DIR/$default" && default=""
      while true; do
        al_ask "What should your $([[ -n ${AL_HOMES[*]+set} ]] && printf 'new ')agent be called?" "$default"
        if [[ -z $AL_REPLY ]]; then
          continue
        elif ! [[ $AL_REPLY =~ $AL_NAME_PATTERN ]]; then
          al_fail_line "\"$AL_REPLY\" won't work: use letters, digits, spaces and hyphens."
        elif al_is_home "$AL_AGENTS_DIR/$AL_REPLY"; then
          al_fail_line "$AL_REPLY is already an agent: pick another name."
        else
          break
        fi
        [[ $AL_MODE == guide ]] || al_die "No usable name." 2
      done
      AL_NAME=$AL_REPLY
    fi
    AL_NEW_HOME="$AL_AGENTS_DIR/$AL_NAME"
  fi
  [[ -n $AL_NAME ]] || AL_NAME=$(basename "$AL_NEW_HOME")
  [[ $AL_NAME =~ $AL_NAME_PATTERN ]] || AL_NAME=""
  if al_is_home "$AL_NEW_HOME"; then
    AL_HOMES=("$AL_NEW_HOME")
    AL_NEW_HOME=""
    return
  fi
  problem=$(al_folder_problem "$AL_NEW_HOME")
  if [[ -n $problem ]]; then
    al_fail_line "$problem"
    al_note "Pick another folder with --name or --home, then run the guide again."
    exit 1
  fi
  if al_folder_has_files "$AL_NEW_HOME"; then
    al_choose "$(al_show_path "$AL_NEW_HOME") already holds files. Set the agent up there anyway?" \
      "No"$'\t'"pick another folder" "Yes, set it up there"
    [[ $AL_CHOICE == 2 ]] || {
      al_note "Pick another folder with --name or --home, then run the guide again."
      exit 0
    }
  fi
}

# --- The plugin ---

# Set by check_plugin for show_plugin and the packages steps.
AL_PLAN_OK=""
AL_BASE_ROOT=""
AL_BASE_EXTRA=()
AL_BASE_WANT_MARKET=""

# al_base_copies <marketplace> [clone]: for a plugin built on agentlayer, the agentlayer copy it runs on, from that
# marketplace (and that clone, when given). Sets AL_BASE_ROOT to that copy for this folder and AL_BASE_EXTRA to every
# other one ("marketplace<SEP>scope"), which would load beside it. False when there's no marketplace to look for yet.
al_base_copies() {
  local want_root="" folder plugin market root enabled scope dev runs_on
  AL_BASE_WANT_MARKET=$1
  [[ -n $AL_BASE_WANT_MARKET && -d $AL_TARGET ]] || return 1
  [[ -z ${2:-} ]] || want_root=$(al_real_path "$2")
  # The listing was just read for this folder, so AL_LISTING_FOR is its real path.
  while IFS=$AL_SEP read -r folder plugin market root enabled scope dev runs_on; do
    if [[ $plugin == "$AL_PLUGIN" && $enabled == true && ($folder == "$AL_LISTING_FOR" || $folder == "*") ]]; then
      if [[ -z $AL_BASE_ROOT && $market == "$AL_BASE_WANT_MARKET" ]] && [[ -z $want_root || "$(al_real_path "$root")" == "$want_root" ]]; then
        AL_BASE_ROOT=$root
      else
        AL_BASE_EXTRA+=("$market$AL_SEP$scope")
      fi
    fi
  done <<<"$AL_LISTING"
  return 0
}

# al_from_plan <source> <clone>: the installed plugin comes from the plan's clone, or from a marketplace (the plan's
# one, when its name is known).
al_from_plan() {
  if [[ -n $2 ]] && ! { [[ $AL_PLUGIN_SOURCE == "$1" ]] && al_same_folder "$AL_PLUGIN_ROOT" "$2"; }; then
    AL_DETAIL="$AL_DETAIL, not your clone"
    return 1
  fi
  if [[ -z $2 && $AL_PLUGIN_DEV == true ]]; then
    AL_DETAIL="$AL_DETAIL, not the marketplace"
    return 1
  fi
  if [[ -z $2 && -n $1 && $AL_PLUGIN_SOURCE != "$1" ]]; then
    AL_DETAIL="$AL_DETAIL, not the $1 one"
    return 1
  fi
}

# The install that's there, against the folder's plan.
check_plugin() {
  local plugin source repo clone base base_clone strict
  AL_PLAN_OK="" AL_BASE_ROOT="" AL_BASE_EXTRA=() AL_BASE_WANT_MARKET=""
  al_plan_for "$AL_TARGET"
  IFS=$AL_SEP read -r plugin source repo clone base base_clone strict <<<"$AL_PLAN"
  if ! al_claude_plugin_for_home "$AL_TARGET" "$plugin"; then
    AL_DETAIL="not installed for this folder"
    [[ $plugin == "$AL_PLUGIN" ]] || al_base_copies "$base" "$base_clone" || true
    return 1
  fi
  if [[ $AL_PLUGIN_DEV == true ]]; then
    AL_DETAIL="dev install from $(al_show_path "$AL_PLUGIN_ROOT")"
  else
    AL_DETAIL="from the $AL_PLUGIN_SOURCE marketplace"
  fi
  if [[ $AL_PLUGIN_ENABLED != true ]]; then
    AL_DETAIL="$AL_DETAIL, but turned off"
    return 1
  fi
  [[ -z $strict ]] || al_from_plan "$source" "$clone" || return 1
  AL_PLAN_OK=1
  # agentlayer runs on itself, so its own copy is the one expected and any other is a second.
  [[ $plugin != "$AL_PLUGIN" ]] || base_clone=$AL_PLUGIN_ROOT
  al_base_copies "${AL_PLUGIN_RUNS_ON:-$AL_PLUGIN_SOURCE}" "$base_clone" || return 0
  if [[ -z $AL_BASE_ROOT ]]; then
    AL_DETAIL="$AL_DETAIL, but not the $AL_PLUGIN it runs on"
    return 1
  fi
  if ((${#AL_BASE_EXTRA[@]} > 0)); then
    AL_DETAIL="$AL_DETAIL, beside a second copy of $AL_PLUGIN"
    return 1
  fi
}

# A copy this folder shouldn't load: a user-wide one is switched off for this folder only, a local one removed.
al_removal() {
  local plugin=$1 market=$2 scope=$3
  if [[ $scope == user ]]; then
    printf 'cd %s && %s plugin disable %s@%s -s local' "$(al_show_path "$AL_TARGET")" "$(al_tool_path claude)" "$plugin" "$market"
  else
    printf 'cd %s && %s plugin uninstall %s@%s -s %s' "$(al_show_path "$AL_TARGET")" "$(al_tool_path claude)" "$plugin" "$market" "$scope"
  fi
}

show_plugin() {
  local plugin source repo clone base base_clone strict home claude extra market scope remove=() add=()
  IFS=$AL_SEP read -r plugin source repo clone base base_clone strict <<<"$AL_PLAN"
  home=$(al_show_path "$AL_TARGET")
  claude=$(al_tool_path claude)
  if [[ -n $AL_PLUGIN_SOURCE && $AL_PLUGIN_ENABLED != true ]]; then
    al_para "The plugin is installed for this folder but turned off, which happens when the trust question is dismissed. Turn it back on:"
    al_box "cd $home && $claude plugin enable $plugin@$AL_PLUGIN_SOURCE -s local"
    return
  fi
  if [[ -z $AL_PLAN_OK && -n $AL_PLUGIN_SOURCE ]]; then
    if [[ $AL_PLUGIN_SCOPE == user ]]; then
      al_para "This folder uses the plugin from $AL_PLUGIN_SOURCE that every folder shares, not the one you picked. The first line switches that copy off for this folder only."
    else
      al_para "This folder has the plugin from $AL_PLUGIN_SOURCE, not the one you picked. The first line removes that copy."
    fi
    remove+=("$(al_removal "$plugin" "$AL_PLUGIN_SOURCE" "$AL_PLUGIN_SCOPE")")
  fi
  if ((${#AL_BASE_EXTRA[@]} > 0)); then
    al_para "This folder also has a second copy of $AL_PLUGIN, and both would load, each hook and tool twice. The line for each takes it out of this folder."
    for extra in "${AL_BASE_EXTRA[@]}"; do
      market=${extra%%"$AL_SEP"*}
      scope=${extra#*"$AL_SEP"}
      remove+=("$(al_removal "$AL_PLUGIN" "$market" "$scope")")
    done
  fi
  if [[ -n $AL_PLAN_OK ]]; then
    if [[ -z $AL_BASE_ROOT ]]; then
      al_para "$plugin runs on $AL_PLUGIN, from the $AL_BASE_WANT_MARKET marketplace. Switch it on for this folder:"
      add=("cd $home && $claude plugin install $AL_PLUGIN@$AL_BASE_WANT_MARKET -s local")
    fi
  elif [[ -n $clone ]]; then
    if [[ $plugin == "$AL_PLUGIN" ]]; then
      al_para "Add your clone as a marketplace, then switch the plugin on for this folder only. If a line says the marketplace is already added, that's fine."
    else
      al_para "Add the clones as marketplaces, then switch $plugin on for this folder only; $AL_PLUGIN comes with it. If a line says a marketplace is already added, that's fine."
      [[ -z $base_clone ]] || add+=("$claude plugin marketplace add $(al_show_path "$base_clone")")
      [[ $base != "$AL_MARKETPLACE_NAME" ]] || add+=("$claude plugin marketplace add $AL_MARKETPLACE_REPO")
    fi
    add+=("$claude plugin marketplace add $(al_show_path "$clone")" "cd $home && $claude plugin install $plugin@$source -s local")
  elif [[ -n $source ]]; then
    al_para "This switches $plugin on for this folder only, from the $source marketplace Claude Code already has."
    add=("cd $home && $claude plugin install $plugin@$source -s local")
  elif [[ $plugin == "$AL_PLUGIN" && $repo == "$AL_MARKETPLACE_REPO" ]]; then
    al_para "This switches the plugin on for this folder only, and adds the AgentLayer marketplace to Claude Code the first time."
    add=("cd $home && $claude plugin install $plugin --marketplace $repo -s local")
  else
    al_para "This switches $plugin on for this folder only$([[ $plugin != "$AL_PLUGIN" ]] && printf ', with %s, which it runs on,' "$AL_PLUGIN") and adds the $repo marketplace to Claude Code the first time. A private one needs Git access to it, as for a git clone: gh auth login then gh auth setup-git sets that up."
    add=("cd $home && $claude plugin install $plugin --marketplace $(al_show_path "$repo") -s local")
  fi
  al_box ${remove[@]+"${remove[@]}"} ${add[@]+"${add[@]}"}
}

# --- Packages ---

AL_ROOT=""

check_packages() {
  al_packages_ready "$AL_ROOT" && return 0
  AL_DETAIL="not installed"
  return 1
}

show_packages() {
  al_para "The plugin's packages, and the browser its web tools use: about 300 MB the first time."
  al_box "cd $(al_show_path "$AL_ROOT") && $(al_tool_path bun) install"
}

AL_TEAM_ROOT=""

check_team_packages() {
  [[ -d $AL_TEAM_ROOT/node_modules ]] && return 0
  AL_DETAIL="not installed"
  return 1
}

show_team_packages() {
  al_para "${AL_PLAN%%"$AL_SEP"*}'s own packages."
  al_box "cd $(al_show_path "$AL_TEAM_ROOT") && $(al_tool_path bun) install"
}

# --- Your agents ---

al_plugin_version() {
  sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1/.claude-plugin/plugin.json" 2>/dev/null | head -n 1
}

al_home_version() {
  sed -n 's/.*"templateVersion"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$1/.state/version.json" 2>/dev/null | head -n 1
}

# al_table <row>...: tab-separated cells, the first row the header.
al_table() {
  local row i pad line cells=() widths=()
  for row in "$@"; do
    IFS=$'\t' read -r -a cells <<<"$row"
    for ((i = 0; i < ${#cells[@]}; i++)); do
      ((${#cells[i]} > ${widths[i]:-0})) && widths[i]=${#cells[i]}
    done
  done
  al_table_rule "$B_TL" "$B_TJ" "$B_TR" "${widths[@]}"
  for row in "$@"; do
    IFS=$'\t' read -r -a cells <<<"$row"
    line=""
    for ((i = 0; i < ${#widths[@]}; i++)); do
      pad=$(al_repeat ' ' $((widths[i] - ${#cells[i]})))
      if [[ $row == "$1" ]]; then
        line="$line$C_DIM$B_V$C_RESET $C_BOLD${cells[i]}$C_RESET$pad "
      else
        line="$line$C_DIM$B_V$C_RESET ${cells[i]}$pad "
      fi
    done
    printf '  %s%s%s%s\n' "$line" "$C_DIM" "$B_V" "$C_RESET"
    [[ $row == "$1" ]] && al_table_rule "$B_LJ" "$B_X" "$B_RJ" "${widths[@]}"
  done
  al_table_rule "$B_BL" "$B_BJ" "$B_BR" "${widths[@]}"
}

al_table_rule() {
  local left=$1 joint=$2 right=$3 line="" width
  shift 3
  for width in "$@"; do line="$line${line:+$joint}$(al_repeat "$B_H" $((width + 2)))"; done
  printf '  %s%s%s%s%s\n' "$C_DIM" "$left" "$line" "$right" "$C_RESET"
}

# Read fresh, so a fix made at a step shows here.
al_agents_table() {
  local home name plugin version behind billing team base rows=() notes=()
  for home in ${AL_HOMES[@]+"${AL_HOMES[@]}"}; do
    name=$(basename "$home")
    AL_LISTING="" team="" base=""
    al_top_plugin "$home"
    if [[ $AL_TOP != "$AL_PLUGIN" ]] && al_plugin_for_home "$home" "$AL_TOP"; then
      version=$(al_plugin_version "$AL_PLUGIN_ROOT")
      [[ $AL_PLUGIN_ENABLED == true ]] || version="turned off"
      team="$AL_TOP ${version:-installed} + $AL_PLUGIN "
      base=$AL_PLUGIN_RUNS_ON
    fi
    # A team agent's agentlayer is the copy its plugin runs on, the one the check reads, not whichever is listed first.
    if ! al_plugin_for_home "$home" "$AL_PLUGIN" "$base"; then
      plugin="not installed"
    elif [[ $AL_PLUGIN_ENABLED != true ]]; then
      plugin="turned off"
    elif ! al_packages_ready "$AL_PLUGIN_ROOT"; then
      plugin="no packages"
    else
      version=$(al_plugin_version "$AL_PLUGIN_ROOT")
      plugin=${version:-installed}
      [[ $AL_PLUGIN_DEV == true ]] && plugin="$plugin (dev)"
      behind=$(al_home_version "$home")
      if [[ -n $version && -n $behind ]] && ! al_version_ge "$behind" "$version"; then
        notes+=("$name's home is set up for $behind and its plugin is $version: start $name and run $(al_skill "$(al_host_of "$home")" upgrade).")
      elif [[ $AL_PLUGIN_ROOT == "$AL_CODEX_COPY" && -n $version ]] && ! al_version_ge "$version" "${AL_CODEX_VERSION:-0}"; then
        notes+=("Codex has $AL_CODEX_VERSION and $name runs $version: start $name and run $(al_skill codex upgrade).")
      fi
    fi
    if [[ $(al_host_of "$home") == codex ]]; then
      if al_codex_account "$home"; then billing="own account"; else billing="login"; fi
    elif [[ -f $home/.state/secrets/.env.claude.json ]]; then
      billing="token"
    else
      billing="login"
    fi
    rows+=("$name"$'\t'"$(al_show_path "$home")"$'\t'"$team$plugin"$'\t'"$billing"$'\t'"$(start_line "$home" "" launcher)")
  done
  printf '\n  %sYour agents%s\n\n' "$C_BOLD" "$C_RESET"
  al_table "Agent"$'\t'"Folder"$'\t'"Plugin"$'\t'"Billing"$'\t'"Start" "${rows[@]}"
  for name in ${notes[@]+"${notes[@]}"}; do
    printf '\n'
    al_note "$name"
  done
}

# --- Start ---

# A home with its own Claude subscription starts with the agent launcher, which passes that file to Claude Code;
# started with claude, it would bill the default login instead.
start_line() {
  local home=$1 init=$2 only=${3:-} claude cd picked="" host
  if [[ $home == "$AL_NEW_HOME" && -n $AL_NEW_HOME ]]; then host=$AL_HOST; else host=$(al_host_of "$home"); fi
  if [[ $host == codex ]]; then
    codex_start_line "$@"
    return
  fi
  claude=$(al_tool_path claude)
  # Setup walks the packs the guide got ready first; with none picked it offers them all as usual.
  [[ -n $AL_PACKS && $AL_PACKS != none ]] && picked=" packs=$AL_PACKS"
  [[ -n $only ]] || cd="cd $(al_show_path "$home") && "
  if [[ -z $init && -f $home/.state/secrets/.env.claude.json ]]; then
    printf '%sagent' "${cd:-}"
  elif [[ -z $init ]]; then
    printf '%s%s' "${cd:-}" "$claude"
  elif [[ -n $AL_NAME ]]; then
    printf 'cd %s && %s "/%s:init name=%s%s"' "$(al_show_path "$home")" "$claude" "$AL_PLUGIN" "$AL_NAME" "$picked"
  else
    printf 'cd %s && %s "/%s:init%s"' "$(al_show_path "$home")" "$claude" "$AL_PLUGIN" "$picked"
  fi
}

# A skill by the name its app starts it with.
al_skill() {
  if [[ $1 == codex ]]; then printf '$%s:%s' "$AL_PLUGIN" "$2"; else printf '/%s:%s' "$AL_PLUGIN" "$2"; fi
}

# In single quotes, since double ones would have the shell read the skill's $ as a variable.
codex_start_line() {
  local home=$1 init=$2 only=${3:-} codex cd="" words=""
  codex=$(al_tool_path codex)
  [[ -n $only ]] || cd="cd $(al_show_path "$home") && "
  if [[ -n $init ]]; then
    words="$(al_skill codex init)${AL_NAME:+ name=$AL_NAME}"
    [[ -z $AL_PACKS || $AL_PACKS == none ]] || words="$words packs=$AL_PACKS"
    printf "%s%s '%s'" "$cd" "$codex" "$words"
  elif al_codex_account "$home"; then
    printf '%sagent --codex' "$cd"
  else
    printf '%s%s' "$cd" "$codex"
  fi
}

finish() {
  [[ -n $AL_SHOW_AGENTS ]] && al_agents_table
  printf '\n'
  if ((AL_PENDING > 0)); then
    al_para "$AL_PENDING required step(s) left. Run the same line again when they're done; finished steps are skipped."
    printf '\n'
    exit 1
  fi
  [[ $AL_MODE == check ]] && {
    al_para "Everything's set up."
    printf '\n'
    exit 0
  }
  if [[ -n $AL_NEW_HOME ]]; then
    al_para "Ready. Start setup, which asks a few questions and wakes your agent:"
    al_box "$(start_line "$AL_NEW_HOME" init)"
    [[ $AL_HOST != codex ]] || al_note "Codex first asks whether you trust this folder, then lists the agent's hooks, which load its memory and save each session. Check that they all run src/cli.ts from the plugin above, and trust them. Setup starts after that."
  else
    al_para "All set. To start an agent, run its Start command in its folder. For $(basename "${AL_HOMES[0]:-}"):"
    al_box "$(start_line "${AL_HOMES[0]:-}" "")"
    al_note "A new agent: run the guide again and choose Set up a new agent."
  fi
  printf '\n'
}

# Homes on one plugin folder share its packages, so each folder is checked once.
plugin_steps_for() {
  local plugin host=$AL_HOST
  [[ $1 == "$AL_NEW_HOME" ]] || host=$(al_host_of "$1")
  if [[ $host == codex ]]; then
    codex_steps_for "$1"
    return 0
  fi
  AL_TARGET=$1
  al_step "Plugin for $(basename "$1")" required check_plugin show_plugin || return 0
  AL_ROOT=${AL_BASE_ROOT:-$AL_PLUGIN_ROOT}
  AL_FIRST_ROOT=${AL_FIRST_ROOT:-$AL_ROOT}
  if [[ $AL_ROOTS != *"|$AL_ROOT|"* ]]; then
    AL_ROOTS="$AL_ROOTS|$AL_ROOT|"
    al_step "Packages" required check_packages show_packages
  fi
  plugin=${AL_PLAN%%"$AL_SEP"*}
  if [[ $plugin != "$AL_PLUGIN" && -n $AL_BASE_ROOT && -f $AL_PLUGIN_ROOT/package.json ]]; then
    AL_TEAM_ROOT=$AL_PLUGIN_ROOT
    al_step "Packages for $plugin" required check_team_packages show_team_packages
  fi
  return 0
}

# --- The agent command ---

# Where the guide adds agent(): the profile a new terminal reads. A Mac terminal starts bash as a login shell, which
# reads .bash_profile and not .bashrc.
agent_rc() {
  case ${SHELL##*/}:$(uname -s) in
    zsh:*) printf '%s/.zshrc' "$HOME" ;;
    bash:Darwin) printf '%s/.bash_profile' "$HOME" ;;
    *) printf '%s/.bashrc' "$HOME" ;;
  esac
}

agent_function() {
  sed -n '/^agent() {$/,/^}$/p' "$1" 2>/dev/null
}

# The profile's last agent(), the one a shell keeps, has to be the plugin's own, word for word.
check_agent_command() {
  local shipped
  shipped=$(agent_function "$AL_FIRST_ROOT/templates/shell/agent.sh") || return 1
  [[ -n $shipped && $(agent_function "$(agent_rc)") == *"$shipped" ]]
}

show_agent_command() {
  al_para "Your terminal loads the agent command from $(al_show_path "$(agent_rc)"). Run this to add it or replace an older copy, then open a new terminal."
  printf '\n'
  al_box "bun $(al_show_path "$AL_FIRST_ROOT/$AGENT_COMMAND_SCRIPT") --home $(al_show_path "$AL_COMMAND_HOME")"
}

AGENT_COMMAND_SCRIPT="skills/configure-skills/scripts/agent-command.ts"

# Shown once an agent has its own Claude account, or the profile holds an agent() that starts Codex.
agent_command_step() {
  local home installed
  [[ -f $AL_FIRST_ROOT/$AGENT_COMMAND_SCRIPT ]] || return 0
  installed=$(agent_function "$(agent_rc)") || installed=""
  for home in ${AL_HOMES[@]+"${AL_HOMES[@]}"}; do
    if [[ -f $home/.state/secrets/.env.claude.json || $installed == *'"--codex"'* ]]; then
      AL_COMMAND_HOME=$home
      al_step "The agent command" recommended check_agent_command show_agent_command
      return 0
    fi
  done
}

# The end of every guide.
al_agent_steps() {
  local home problem=""
  if ((AL_PENDING > 0)); then finish; fi
  # Where the plugin comes from is the machine's, so it's settled before the agent is named.
  al_resolve_source
  if al_adding_agent; then
    choose_new_home
  fi
  if [[ -n $AL_NEW_HOME ]]; then
    problem=$(al_pin_problem "$AL_NEW_HOME")
  else
    for home in ${AL_HOMES[@]+"${AL_HOMES[@]}"}; do
      [[ -z $problem ]] && problem=$(al_pin_problem "$home")
    done
  fi
  if [[ -n $problem ]]; then
    al_fail_line "$problem"
    exit 1
  fi
  if [[ -n $AL_NEW_HOME ]]; then
    printf '\n  %sNew agent: %s%s\n\n' "$C_BOLD" "$(basename "$AL_NEW_HOME")" "$C_RESET"
  else
    AL_QUIET=1 AL_SHOW_AGENTS=1
  fi
  if [[ -n $AL_NEW_HOME ]]; then
    AL_TARGET=$AL_NEW_HOME
    al_step "$(basename "$AL_NEW_HOME")'s folder" required check_folder show_folder || finish
    plugin_steps_for "$AL_NEW_HOME"
  else
    for home in ${AL_HOMES[@]+"${AL_HOMES[@]}"}; do plugin_steps_for "$home"; done
    AL_QUIET=""
  fi
  agent_command_step
  os_after_agents
  finish
}

# Remembered before the refresh, so commands can tell what the user's own shell will find.
AL_USER_PATH=$PATH
# agentlayer:end
