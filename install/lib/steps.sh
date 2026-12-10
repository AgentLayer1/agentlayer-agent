# shellcheck shell=bash
# The step runner: a check, a card that shows what to do, and the keys that wait on it. Loaded by ../lib.sh.
# --- Steps ------------------------------------------------------------------------

# al_step <title> <required|recommended|optional> <check> <show>
# A check sets AL_DETAIL and succeeds when the step is done. A show prints what to do, using
# al_link (the o key) and al_box (the c key). Optional steps are listed, never waited on.
al_step() {
  local title=$1 kind=$2 check=$3 show=$4
  al_refresh_path
  AL_DETAIL=""
  if "$check"; then
    [[ -n $AL_QUIET ]] || al_done "$title" "$AL_DETAIL"
    return 0
  fi
  if [[ $AL_MODE == check ]]; then
    al_todo_line "$title" "$kind $G_DOT $AL_DETAIL"
    [[ $kind == required ]] && AL_PENDING=$((AL_PENDING + 1))
    return 1
  fi
  if [[ $kind == optional && $AL_MODE == guide ]]; then
    AL_LINK=""
    "$show" >/dev/null
    al_todo_line "$title" "optional${AL_LINK:+ $G_DOT $AL_LINK}"
    return 1
  fi
  AL_LINK="" AL_COMMAND=""
  al_card_title "$title" "$kind"
  [[ -n $AL_DETAIL ]] && printf '  %s%s %s%s\n\n' "$C_YELLOW" "$G_TODO" "$AL_DETAIL" "$C_RESET"
  "$show"
  if [[ $AL_MODE == list ]]; then
    [[ $kind == required ]] && AL_PENDING=$((AL_PENDING + 1))
    return 1
  fi
  al_wait "$kind" "$check" "$show"
}

al_keys_line() {
  local keys=""
  [[ -n $AL_LINK ]] && keys="$keys  [o] open link "
  [[ -n $AL_COMMAND ]] && keys="$keys  [c] copy "
  keys="$keys  [t] terminal here   [Enter] check "
  [[ $1 != required ]] && keys="$keys  [s] skip "
  printf '\n  %s%s  [q] quit%s\n' "$C_DIM" "$keys" "$C_RESET"
}

# After the user acted, so the plugin list is read again too.
al_recheck() {
  al_refresh_path
  AL_DETAIL="" AL_LISTING=""
  if "$1"; then
    al_done "Done" "$AL_DETAIL"
    return 0
  fi
  al_fail_line "Not yet: $AL_DETAIL"
  return 1
}

# A failed re-check redraws the step: the user may have moved it to another unfinished state with another fix.
al_redraw() {
  AL_LINK="" AL_COMMAND=""
  printf '\n'
  "$1"
  al_keys_line "$2"
}

al_wait() {
  local kind=$1 check=$2 show=$3
  al_keys_line "$kind"
  while true; do
    al_read_key || al_quit
    case "$AL_KEY" in
      "") al_recheck "$check" && return 0
        al_redraw "$show" "$kind" ;;
      o | O) [[ -n $AL_LINK ]] && al_open_link "$AL_LINK" ;;
      c | C) [[ -n $AL_COMMAND ]] && al_copy "$AL_COMMAND" ;;
      t | T)
        printf '\n    %sYour shell, here. Run the command, then type exit to come back.%s\n\n' "$C_DIM" "$C_RESET"
        "${SHELL:-/bin/bash}" -l || true
        al_recheck "$check" && return 0
        al_redraw "$show" "$kind"
        ;;
      s | S)
        if [[ $kind != required ]]; then
          printf '    %sSkipped.%s\n' "$C_DIM" "$C_RESET"
          return 1
        fi
        printf '    %sThis one is required: the agent needs it.%s\n' "$C_DIM" "$C_RESET"
        ;;
      q | Q) al_quit ;;
    esac
  done
}
# agentlayer:end
