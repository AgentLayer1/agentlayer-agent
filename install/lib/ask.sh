# shellcheck shell=bash
# Keys, questions and the welcome menu. Loaded by ../lib.sh.
# --- Keys and questions -----------------------------------------------------------

al_read_key() {
  local key=""
  IFS= read -r -s -n1 key || return 1
  AL_KEY=$key
}

# A question's first line, marked so it stands apart from the checklist; any further lines are its explanation.
al_question() {
  local line first=1
  printf '\n'
  while IFS= read -r line; do
    if [[ -n $first ]]; then
      printf '  %s%s%s  %s%s%s\n' "$C_PRIMARY" "$G_ASK" "$C_RESET" "$C_BOLD" "$line" "$C_RESET"
      first=""
    else
      printf '  %s%s%s  %s%s%s\n' "$C_DIM" "$G_RAIL" "$C_RESET" "$C_DIM" "$line" "$C_RESET"
    fi
  done <<<"$1"
}

# al_ask <question> <default> [hint]: a typed answer, the default when left empty. The prompt line shows the hint in
# brackets, or "Enter for <default>" when there's a default.
al_ask() {
  local question=$1 default=$2 hint=${3:-} reply=""
  if [[ $AL_MODE != guide ]]; then
    AL_REPLY=$default
    return
  fi
  [[ -z $default ]] || hint="Enter for $default"
  al_question "$question"
  al_prompt "${hint:+($hint)}"
  # With no default to fall back on, a closed input would ask forever.
  IFS= read -r reply || { [[ -n $default ]] || al_quit; reply=""; }
  AL_REPLY=${reply:-$default}
}

# al_choose <question> <option>...: sets AL_CHOICE to the picked option's number, the first being the default, and q
# quits the guide. Up to 9. An option is "label<TAB>detail"; the details line up in a dimmed column.
al_choose() {
  local question=$1 option label width=0 count number=0 range
  shift
  count=$#
  AL_CHOICE=1
  [[ $AL_MODE == guide ]] || return 0
  for option in "$@"; do
    label=${option%%$'\t'*}
    ((${#label} <= width)) || width=${#label}
  done
  al_question "$question"
  al_rail
  for option in "$@"; do
    number=$((number + 1))
    label=${option%%$'\t'*}
    al_option "$number" "$label" "$width" "${option:${#label}+1}"
  done
  al_rail
  if ((count == 2)); then range="1 or 2"; else range="1-$count"; fi
  al_prompt "Choose $range (Enter for 1, q to quit):"
  while al_read_key; do
    if [[ -z $AL_KEY ]]; then
      break
    elif [[ $AL_KEY == [qQ] ]]; then
      printf 'q\n'
      al_quit
    elif [[ $AL_KEY == [1-9] ]] && ((AL_KEY <= count)); then
      AL_CHOICE=$AL_KEY
      break
    fi
  done
  printf '%s\n' "$AL_CHOICE"
}

al_open_link() {
  case "$(uname -s)" in
    Darwin) open "$1" >/dev/null 2>&1 ;;
    *) xdg-open "$1" >/dev/null 2>&1 ;;
  esac || printf '    Open it yourself: %s\n' "$1"
}

al_copy() {
  if command -v pbcopy >/dev/null 2>&1; then
    printf '%s' "$1" | pbcopy
  elif command -v wl-copy >/dev/null 2>&1; then
    printf '%s' "$1" | wl-copy
  elif command -v xclip >/dev/null 2>&1; then
    printf '%s' "$1" | xclip -selection clipboard
  else
    printf '    No clipboard tool here; select the command above instead.\n'
    return
  fi
  printf '    %sCopied.%s\n' "$C_GREEN" "$C_RESET"
}

al_quit() {
  printf '\n  Stopped here. Run the same line again any time: finished steps are skipped.\n\n'
  exit 0
}

# Asked only when the command line hasn't already said what to do, and only with someone at the keyboard.
al_menu() {
  if [[ $AL_MODE != guide || -n $AL_GOAL || -n $AL_NAME || -n $AL_HOME ]]; then
    AL_GOAL=${AL_GOAL:-agent}
    return 0
  fi
  AL_GOAL=agent
  if [[ -n ${AL_HOMES[*]+set} ]]; then
    al_menu_with_homes
    return 0
  fi
  al_choose "What would you like to do?" \
    "Set up an agent"$'\t'"the tools, then the agent's folder and plugin" \
    "Prepare this $AL_MACHINE"$'\t'"only the apps and tools, ready for an agent later" \
    "Check this $AL_MACHINE"$'\t'"a list of what's done and what's left" \
    "See what AgentLayer changed, and remove it"$'\t'"lists it all first; you run each step"
  case $AL_CHOICE in
    2) AL_GOAL=prereqs ;;
    3) AL_MODE=check ;;
    4) AL_GOAL=remove ;;
  esac
}

# With agents already here, Enter stays the safe choice: checking them, never starting a new one.
al_menu_with_homes() {
  local home names="" count=${#AL_HOMES[@]} have
  for home in "${AL_HOMES[@]}"; do names="$names${names:+, }$(basename "$home")"; done
  if ((count == 1)); then have="You have one agent: $names."; else have="You have $count agents: $names."; fi
  al_choose "What would you like to do?"$'\n'"$have" \
    "Check my agents"$'\t'"fixes anything missing, then shows how to start each one" \
    "Set up a new agent"$'\t'"asks where its plugin comes from, then its name" \
    "See what AgentLayer changed, and remove it"$'\t'"lists it all first; you run each step"
  case $AL_CHOICE in
    2) AL_NEW_AGENT=1 ;;
    3) AL_GOAL=remove ;;
  esac
}
# agentlayer:end
