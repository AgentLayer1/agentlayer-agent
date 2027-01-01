# shellcheck shell=bash
# See what AgentLayer changed, and remove it: the plugin's own footprint list, then one step per item, each shown for
# the user to run or edit. Like every step, it checks and shows; it removes nothing itself. Loaded by ../lib.sh.
# --- Remove ---

AL_REMOVE_DOCS=https://agentlayer.one/docs/run/uninstall
# The plugin's CLI, which lists the footprint.
AL_FOOTPRINT=""
# The item a step is on, from one footprint record.
AL_RM_ID="" AL_RM_GROUP="" AL_RM_HOME="" AL_RM_AREA="" AL_RM_TITLE="" AL_RM_WHY="" AL_RM_KIND="" AL_RM_FILE=""
AL_RM_LIST="" AL_RM_NOTE="" AL_RM_ALT=""
# A manual item ticks once its card has been shown and the user says it's done: nothing here can check it.
AL_RM_SHOWN=""
AL_RM_REMAINING=""
AL_RM_HEADING=""

# Its errors show, so a list that can't be read names the file; only the check on each keypress keeps quiet.
al_footprint() {
  bun "$AL_FOOTPRINT" footprint "$@" </dev/null
}

# The CLI of the plugin copy an agent here loads, else of Codex's fixed copy, else of the usual clone, else of any copy Claude Code has of it,
# whichever folder it's installed for: an agent outside the usual folder has one too.
al_footprint_cli() {
  local home plugin root
  for home in ${AL_HOMES[@]+"${AL_HOMES[@]}"}; do
    if al_plugin_for_home "$home" && [[ -f $AL_PLUGIN_ROOT/src/cli.ts ]]; then
      printf '%s' "$AL_PLUGIN_ROOT/src/cli.ts"
      return 0
    fi
  done
  if [[ -f $AL_CODEX_COPY/src/cli.ts ]]; then
    printf '%s' "$AL_CODEX_COPY/src/cli.ts"
    return 0
  fi
  if [[ -f $AL_DEFAULT_CLONE/src/cli.ts ]]; then
    printf '%s' "$AL_DEFAULT_CLONE/src/cli.ts"
    return 0
  fi
  al_plugin_listing "$HOME"
  while IFS=$AL_SEP read -r _ plugin _ root _; do
    if [[ $plugin == "$AL_PLUGIN" && -f $root/src/cli.ts ]]; then
      printf '%s' "$root/src/cli.ts"
      return 0
    fi
  done <<<"$AL_LISTING"
  return 1
}

# Stops the guide when the list can't be read: nothing after it could be checked.
al_footprint_failed() {
  al_para "The list couldn't be read, so nothing here can be checked. Fix what it names above, then run the guide again. The page below lists every item, to check by hand."
  al_link "$AL_REMOVE_DOCS"
  printf '\n'
  exit 1
}

# A footprint record, its tab-separated fields read through a separator that read doesn't collapse.
al_read_record() {
  local kind
  IFS=$'\x1d' read -r kind AL_RM_ID AL_RM_GROUP AL_RM_HOME AL_RM_AREA AL_RM_TITLE AL_RM_WHY AL_RM_KIND AL_RM_FILE \
    AL_RM_LIST AL_RM_NOTE AL_RM_ALT <<<"${1//$'\t'/$'\x1d'}"
}

# What can't be checked from here (Xcode's list, or every step once the plugin's folder is gone) ticks when the user
# presses Enter on its shown card: they're saying it's done. A list that fails while the plugin is still there (a file
# left half-edited) never ticks.
check_removal() {
  local out
  if [[ $AL_RM_KIND == manual || ! -f $AL_FOOTPRINT ]]; then
    if [[ $AL_RM_SHOWN != "$AL_RM_ID" ]]; then
      AL_DETAIL="can't be checked from here"
      return 1
    fi
    AL_DETAIL="done by you"
    return 0
  fi
  if ! out=$(al_footprint --steps "--id=$AL_RM_ID" 2>/dev/null); then
    AL_DETAIL="the list can't read it now: check the file you edited"
    return 1
  fi
  if [[ $'\n'$out == *$'\nitem\t'* ]]; then
    AL_DETAIL="still there"
    return 1
  fi
  AL_DETAIL="gone"
}

show_removal() {
  local entries=()
  IFS=$'\x1f' read -r -a entries <<<"$AL_RM_LIST"
  AL_RM_SHOWN=$AL_RM_ID
  al_para "$AL_RM_WHY"
  printf '\n'
  if [[ $AL_RM_KIND == edit ]]; then
    al_para "Open this file and delete what's below. AgentLayer never edits it for you."
    al_link "$AL_RM_FILE"
  fi
  al_box "${entries[@]}"
  [[ -z $AL_RM_NOTE ]] || al_note "$AL_RM_NOTE"
  [[ -z $AL_RM_ALT ]] || al_note "Or: $AL_RM_ALT"
}

# A heading each time the list moves to another agent or group.
al_removal_heading() {
  local heading
  case $AL_RM_GROUP in
    agent) heading="$(basename "$AL_RM_HOME")'s own" ;;
    shared) heading="Shared by every agent" ;;
    pasted) heading="Settings you pasted" ;;
    leftover) heading="Left behind" ;;
    *) heading="The plugin itself, last, since this list runs from it" ;;
  esac
  [[ $heading != "$AL_RM_HEADING" ]] || return 0
  AL_RM_HEADING=$heading
  printf '\n  %s%s%s%s\n' "$C_BOLD" "$C_PRIMARY" "$heading" "$C_RESET"
}

# The agent's folder is its user's files: kept unless they ask, twice, how to delete it.
al_remove_folder() {
  al_choose "Keep $(basename "$AL_RM_HOME")'s folder?"$'\n'"It holds everything the agent knows: its memory, projects, tasks and reports." \
    "Keep it"$'\t'"your files stay where they are" \
    "Show me how to delete it"$'\t'"for when you're sure"
  if [[ $AL_CHOICE == 2 ]]; then
    al_step "$AL_RM_TITLE" "$AL_RM_AREA" check_removal show_removal || true
  else
    al_done "Kept" "$(al_show_path "$AL_RM_HOME")"
  fi
}

# al_remove_steps <list>: one step per item of a footprint --steps list, in its order.
al_remove_steps() {
  local line records=()
  while IFS= read -r line; do
    case $line in
      item$'\t'*) records+=("$line") ;;
      remaining$'\t'*) AL_RM_REMAINING=${line#remaining$'\t'} ;;
    esac
  done <<<"$1"
  if ((${#records[@]} == 0)); then
    al_para "Nothing to remove."
    return 0
  fi
  for line in "${records[@]}"; do
    al_read_record "$line"
    al_removal_heading
    if [[ $AL_RM_KIND == folder ]]; then
      al_remove_folder
    else
      al_step "$AL_RM_TITLE" "$AL_RM_AREA" check_removal show_removal || true
    fi
  done
}

# al_remove_finish [--home=<folder>]: what's left, and with one agent removed, the agents that stay.
al_remove_finish() {
  local left="" out names="" path paths=()
  if [[ -f $AL_FOOTPRINT ]] && out=$(al_footprint --steps "$@"); then
    left=$(grep -c $'^item\t' <<<"$out" || true)
  fi
  (($# == 0)) || IFS=$'\x1f' read -r -a paths <<<"$AL_RM_REMAINING"
  for path in ${paths[@]+"${paths[@]}"}; do names="$names${names:+, }$(basename "$path")"; done
  printf '\n'
  if [[ -z $left ]]; then
    al_para "The list can't be read now (the plugin's folder is gone, or a settings file won't parse), so the guide can't check what's left. The page below lists every item, to check by hand."
  elif ((left > 0)); then
    al_para "$left item(s) left: the ones you skipped or kept. Run the guide again any time to see them."
  else
    al_para "Everything you chose is gone."
  fi
  [[ -z $names ]] || al_note "Still here: $names. What the agents share stays until the last one goes."
  al_note "Tools you installed along the way (Bun, Node, your agent CLIs, apps) are yours to keep: other software may use them."
  al_link "$AL_REMOVE_DOCS"
  printf '\n'
  exit 0
}

# Lists everything AgentLayer put on this machine, then, with someone at the keyboard, walks through removing one
# agent or all of it. Exits when done.
al_remove() {
  local home line steps options=() picked="" names=() listed=()
  al_panel "A list, not an uninstaller" \
    "Nothing here removes anything by itself. It lists what AgentLayer put on this $AL_MACHINE, then shows each command for you to run yourself. Your agents' folders stay unless you choose to delete one." \
    "Run it again any time. What's gone is simply ticked."
  printf '\n'
  al_refresh_path
  if ! command -v bun >/dev/null 2>&1 || ! AL_FOOTPRINT=$(al_footprint_cli); then
    al_para "The list comes from the plugin itself, and this $AL_MACHINE has no copy of it that runs, or no Bun to run it. The docs list every item and how to remove it by hand:"
    al_link "$AL_REMOVE_DOCS"
    printf '\n'
    exit 0
  fi
  bun "$AL_FOOTPRINT" footprint --no-banner </dev/null || al_footprint_failed
  [[ $AL_MODE == guide ]] || exit 0
  steps=$(al_footprint --steps) || al_footprint_failed
  # The agents to pick from are the list's own: it finds agents outside the usual folder too.
  line=$(grep -m1 $'^homes\t' <<<"$steps")
  [[ -z ${line#homes$'\t'} ]] || IFS=$'\x1f' read -r -a listed <<<"${line#homes$'\t'}"
  options=("Just the list"$'\t'"stop here; nothing is removed")
  ((${#listed[@]} == 0)) || options+=("Remove one agent"$'\t'"its own items; what the agents share stays while one is left")
  options+=("Remove AgentLayer from this $AL_MACHINE"$'\t'"every agent, then what they share")
  al_choose "What would you like to do?" "${options[@]}"
  if ((AL_CHOICE == 1)); then
    al_quit
  elif ((AL_CHOICE == 2)) && ((${#listed[@]} > 0)); then
    picked=${listed[0]}
    if ((${#listed[@]} > 1)); then
      for home in "${listed[@]}"; do names+=("$(basename "$home")"$'\t'"$(al_show_path "$home")"); done
      al_choose "Which agent?" "${names[@]}"
      picked=${listed[AL_CHOICE - 1]}
    fi
    steps=$(al_footprint --steps "--home=$picked") || al_footprint_failed
    al_remove_steps "$steps"
    al_remove_finish "--home=$picked"
  fi
  al_remove_steps "$steps"
  al_remove_finish
}
# agentlayer:end
