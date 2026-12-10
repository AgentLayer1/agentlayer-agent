# shellcheck shell=bash
# How the guide looks: colors, the banner, panels, lines and boxes. Loaded by ../lib.sh.
# --- The look -----------------------------------------------------------------

# Oppi's colors and banner, copies of the plugin's (src/shared/persona.ts, src/hooks/banner.ts): the guide runs
# before any agent exists, so it wears the ones a new agent wakes up with.
AL_COLOR_PRIMARY='#B456A8'
AL_COLOR_ACCENT='#3BAA70'
AL_WORDMARK=(' ╔═╗ ╔═╗ ╔═╗ ╔╗╔ ╔╦╗' ' ╠═╣ ║ ╦ ║╣  ║║║  ║ ' ' ╩ ╩ ╚═╝ ╚═╝ ╝╚╝  ╩ ')

al_rgb() {
  local hex=${1#\#}
  printf '\033[38;2;%d;%d;%dm' $((16#${hex:0:2})) $((16#${hex:2:2})) $((16#${hex:4:2}))
}

# Each terminal gets the closest it can draw: 24-bit, the 256-color palette, or plain magenta and green.
al_style_init() {
  if [[ -t 1 && -z ${NO_COLOR:-} && ${TERM:-dumb} != dumb ]]; then
    C_RESET=$'\033[0m' C_BOLD=$'\033[1m' C_DIM=$'\033[2m'
    C_YELLOW=$'\033[33m' C_RED=$'\033[31m' C_CYAN=$'\033[36m'
    case "${COLORTERM:-}:${TERM:-}" in
      truecolor:* | 24bit:*) AL_DEPTH=24 C_PRIMARY=$(al_rgb "$AL_COLOR_PRIMARY") C_ACCENT=$(al_rgb "$AL_COLOR_ACCENT") ;;
      *256color*) AL_DEPTH=8 C_PRIMARY=$'\033[38;5;133m' C_ACCENT=$'\033[38;5;72m' ;;
      *) AL_DEPTH=3 C_PRIMARY=$'\033[35m' C_ACCENT=$'\033[32m' ;;
    esac
  else
    AL_DEPTH=0 C_RESET='' C_BOLD='' C_DIM='' C_YELLOW='' C_RED='' C_CYAN='' C_PRIMARY='' C_ACCENT=''
  fi
  C_GREEN=$C_ACCENT
  case "${LC_ALL:-${LC_CTYPE:-${LANG:-}}}" in
    *[Uu][Tt][Ff]-8* | *[Uu][Tt][Ff]8*)
      G_DONE='✓' G_TODO='○' G_FAIL='✗' G_ARROW='→' G_DOT='·' G_LOGO='🐙 ' G_ASK='◆' G_RAIL='│' G_END='└'
      B_TL='┌' B_TR='┐' B_BL='└' B_BR='┘' B_H='─' B_V='│'
      B_TJ='┬' B_BJ='┴' B_LJ='├' B_RJ='┤' B_X='┼'
      R_TL='╭' R_TR='╮' R_BL='╰' R_BR='╯'
      ;;
    *)
      G_DONE='ok' G_TODO='..' G_FAIL='!!' G_ARROW='->' G_DOT='-' G_LOGO='' G_ASK='?' G_RAIL='|' G_END='`'
      B_TL='+' B_TR='+' B_BL='+' B_BR='+' B_H='-' B_V='|'
      B_TJ='+' B_BJ='+' B_LJ='+' B_RJ='+' B_X='+'
      R_TL='+' R_TR='+' R_BL='+' R_BR='+'
      ;;
  esac
  AL_WIDTH=78
  if [[ -t 1 ]]; then
    local cols
    cols=$(tput cols 2>/dev/null || echo 78)
    [[ $cols =~ ^[0-9]+$ ]] && ((cols < 78)) && AL_WIDTH=$cols
  fi
}

# Line i of the wordmark's three, shaded from orchid to a lighter pink.
al_shade() {
  local codes=(133 170 212)
  case $AL_DEPTH in
    24) printf '\033[38;2;%d;%d;%dm' $((16#${AL_COLOR_PRIMARY:1:2} + 26 * $1)) $((16#${AL_COLOR_PRIMARY:3:2} + 18 * $1)) \
      $((16#${AL_COLOR_PRIMARY:5:2} + 15 * $1)) ;;
    8) printf '\033[38;5;%sm' "${codes[$1]}" ;;
    *) printf '%s' "$C_PRIMARY" ;;
  esac
}

# A box with a title in its top edge, for what a reader should take in before anything else.
al_panel() {
  local title=$1 width=$((AL_WIDTH - 6)) text line first=1
  local inner=$((width - 4))
  shift
  printf '  %s%s%s %s%s%s %s%s%s\n' "$C_ACCENT" "$R_TL$B_H" "$C_RESET" "$C_BOLD" "$title" "$C_RESET" \
    "$C_ACCENT" "$(al_repeat "$B_H" $((width - ${#title} - 5)))$R_TR" "$C_RESET"
  for text in "$@"; do
    [[ -n $first ]] || printf '  %s%s%s%s%s%s\n' "$C_ACCENT" "$B_V" "$(al_repeat ' ' $((width - 2)))" "$B_V" "$C_RESET"
    first=""
    while IFS= read -r line; do
      line=${line% }
      printf '  %s%s%s %s%s %s%s%s\n' "$C_ACCENT" "$B_V" "$C_RESET" "$line" "$(al_repeat ' ' $((inner - ${#line})))" \
        "$C_ACCENT" "$B_V" "$C_RESET"
    done <<<"$(printf '%s\n' "$text" | fold -s -w "$inner")"
  done
  printf '  %s%s%s\n' "$C_ACCENT" "$R_BL$(al_repeat "$B_H" $((width - 2)))$R_BR" "$C_RESET"
}

al_header() {
  local i
  # The list of what AgentLayer changed shows the wordmark in any mode: the list itself draws none in the guide.
  if [[ $AL_MODE != guide && $AL_GOAL != remove ]]; then
    printf '\n  %s%s%sAgentLayer %s %s%s\n\n' "$C_BOLD" "$C_PRIMARY" "$G_LOGO" "$G_DOT" "$1" "$C_RESET"
    return
  fi
  printf '\n'
  if [[ -n $G_LOGO ]] && ((AL_WIDTH >= 40)); then
    for i in 0 1 2; do printf '  %s%s%s%s\n' "$C_BOLD" "$(al_shade "$i")" "${AL_WORDMARK[i]}" "$C_RESET"; done
    printf '   %s%s===%s=== %s%s\n\n' "$C_BOLD" "$C_ACCENT" "$(printf '%s' "$AL_DEFAULT_NAME" | tr '[:lower:]' '[:upper:]')" "${G_LOGO% }" "$C_RESET"
    printf '   %s%s%s %s%s agentlayer.one/oppi%s\n\n' "$C_BOLD" "$1" "$C_RESET" "$C_DIM" "$G_DOT" "$C_RESET"
  else
    printf '  %s%sAgentLayer %s %s%s\n\n' "$C_BOLD" "$C_PRIMARY" "$G_DOT" "$1" "$C_RESET"
  fi
  if [[ $AL_GOAL == remove ]]; then
    al_panel "A list, not an uninstaller" \
      "Nothing here removes anything by itself. It lists what AgentLayer put on this $AL_MACHINE, then shows each command for you to run yourself. Your agents' folders stay unless you choose to delete one." \
      "Run it again any time. What's gone is simply ticked."
  else
    al_panel "A guide, not an installer" \
      "Nothing here installs or changes anything by itself. It checks this $AL_MACHINE one step at a time and shows what to do: a link to the maker's own site, or a command for you to read, copy and run yourself. Nothing needs sudo." \
      "Run it again any time. Finished steps are simply ticked."
  fi
  printf '\n'
}

# al_option <key> <label> <width> [detail]: an option in a question's block, its detail dimmed after a label column of
# that width.
al_option() {
  printf '  %s%s%s  %s%s%s%s  %s' "$C_DIM" "$G_RAIL" "$C_RESET" "$C_BOLD" "$C_ACCENT" "$1" "$C_RESET" "$2"
  [[ -z ${4:-} ]] || printf '%*s   %s%s%s' $(($3 - ${#2})) '' "$C_DIM" "$4" "$C_RESET"
  printf '\n'
}

al_rail() {
  printf '  %s%s%s\n' "$C_DIM" "$G_RAIL" "$C_RESET"
}

# The line a question waits on, closing its block.
al_prompt() {
  printf '  %s%s%s  %s%s%s ' "$C_DIM" "$G_END" "$C_RESET" "$C_DIM" "$1" "$C_RESET"
}

al_done() {
  if [[ -n $2 ]]; then
    printf '  %s%s%s %s %s%s %s%s\n' "$C_GREEN" "$G_DONE" "$C_RESET" "$1" "$C_DIM" "$G_DOT" "$2" "$C_RESET"
  else
    printf '  %s%s%s %s\n' "$C_GREEN" "$G_DONE" "$C_RESET" "$1"
  fi
}

al_todo_line() {
  printf '  %s%s%s %s %s%s %s%s\n' "$C_YELLOW" "$G_TODO" "$C_RESET" "$1" "$C_DIM" "$G_DOT" "$2" "$C_RESET"
}

al_fail_line() {
  printf '  %s%s %s%s\n' "$C_RED" "$G_FAIL" "$1" "$C_RESET"
}

al_para() {
  printf '%s\n' "$1" | fold -s -w $((AL_WIDTH - 6)) | sed 's/^/    /'
}

al_note() {
  printf '%s' "$C_DIM"
  al_para "$1"
  printf '%s' "$C_RESET"
}

al_link() {
  AL_LINK=$1
  printf '    %s%s %s%s\n' "$C_CYAN" "$G_ARROW" "$1" "$C_RESET"
}

al_repeat() {
  local spaces
  printf -v spaces '%*s' "$2" ''
  printf '%s' "${spaces// /$1}"
}

# The shown commands, boxed; the last box's text is what the c key copies.
al_box() {
  local line width=0
  for line in "$@"; do ((${#line} > width)) && width=${#line}; done
  printf '    %s%s%s\n' "$C_DIM" "$B_TL$(al_repeat "$B_H" $((width + 2)))$B_TR" "$C_RESET"
  for line in "$@"; do
    printf '    %s%s%s %s%s%s%s %s%s%s\n' "$C_DIM" "$B_V" "$C_RESET" "$C_BOLD" "$line" "$C_RESET" \
      "$(al_repeat ' ' $((width - ${#line})))" "$C_DIM" "$B_V" "$C_RESET"
  done
  printf '    %s%s%s\n' "$C_DIM" "$B_BL$(al_repeat "$B_H" $((width + 2)))$B_BR" "$C_RESET"
  AL_COMMAND=$(printf '%s\n' "$@")
}

al_card_title() {
  local title=$1 kind=$2
  local pad=$((AL_WIDTH - ${#title} - ${#kind} - 8))
  ((pad < 1)) && pad=1
  printf '\n  %s%s %s %s%s%s%s\n\n' "$C_BOLD" "$(al_repeat "$B_H" 2)" "$title" \
    "$(al_repeat "$B_H" "$pad")" "$C_RESET" "$C_DIM" " $kind$C_RESET"
}
# agentlayer:end
