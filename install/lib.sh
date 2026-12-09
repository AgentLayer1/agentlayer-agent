# shellcheck shell=bash
# The setup guides' shared parts. A guide only looks: everything here reads, prints or asks.
# Nothing installs, creates, downloads or launches; the user runs every command the guide shows.
# Written for bash 3.2, the bash a fresh Mac runs `curl … | bash` with.

AL_MIN_BUN=1.4.4
AL_MIN_CLAUDE=2.1.314
AL_MIN_CMUX=0.65.2
AL_NAME_PATTERN='^[A-Za-z0-9][A-Za-z0-9 -]*$'
AL_PLUGIN=agentlayer
AL_DEV_MARKETPLACE=agentlayer-dev
AL_MARKETPLACE_NAME=agentlayer
AL_MARKETPLACE_REPO=AgentLayer1/agentlayer-agent-marketplace
AL_PLUGIN_PATTERN='^[a-z0-9][a-z0-9-]*$'
AL_REPO_PATTERN='^([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+|https://[^[:space:]]+)$'
AL_DOCS=https://agentlayer.one/docs/getting-started/install
AL_AGENTS_DIR="$HOME/Documents/Agents"
AL_DEFAULT_NAME=Oppi
AL_DEFAULT_CLONE="$HOME/Developer/agentlayer-agent"
# Where installers put tools before a shell profile puts them on PATH. Overridable so tests see only their stubs.
AL_TOOL_DIRS=${AL_TOOL_DIRS:-"$HOME/.bun/bin:$HOME/.local/bin:$HOME/.local/share/fnm:/opt/homebrew/bin:/usr/local/bin"}

AL_MODE=guide
# agent (set one up) or prereqs (only the apps and tools); empty until a flag or the welcome menu picks.
AL_GOAL=""
# What the guide calls this computer: "this Mac", "your Mac". A guide sets its own.
AL_MACHINE=machine
AL_KEY=""
AL_NAME=""
AL_NEW_AGENT=""
AL_HOME=""
AL_CMUX=""
AL_PATH_CHOICE=""
AL_CLONE=""
AL_PATH_FROM_HOME=""
# What --team and --marketplace named, read once into the plan.
AL_TEAM=""
AL_MARKETPLACE=""
AL_SOURCE_GIVEN=""
AL_PENDING=0
# Set while the agents' own checks run: a passing one stays off the list, which is the machine's, and shows in the table.
AL_QUIET=""
AL_SHOW_AGENTS=""
AL_DETAIL=""
AL_LINK=""
AL_COMMAND=""

al_usage() {
  cat <<EOF
AgentLayer setup guide. It checks this machine and shows each step to do: a link to the maker's site,
or a command for you to read, copy and run. It installs and changes nothing itself.

  --prereqs           only the apps and tools, to get a machine ready before any agent is set up
  --name <name>       set up a new agent called <name> (its folder: ~/Documents/Agents/<name>)
  --home <folder>     set up a new agent in this folder
  --marketplace [<owner/repo>]
                      get the plugin from a marketplace (to use the agent): AgentLayer's, or one you name
  --team <plugin>     with --marketplace <owner/repo>: install your team's plugin, which brings agentlayer with it
  --dev [<folder>]    get the plugin from a local clone or fork (to develop it): of agentlayer, or of a plugin
                      built on it
  --cmux, --no-cmux   use cmux as the agent's workspace, or don't ask (macOS)
  --check             print what's done and what's left, then stop

By hand: $AL_DOCS
EOF
}

al_die() {
  printf '%s\n' "$1" >&2
  exit "${2:-1}"
}

al_parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --name)
        [[ $# -ge 2 ]] || al_die "--name needs a value." 2
        AL_NAME=$2
        shift
        ;;
      --name=*) AL_NAME=${1#--name=} ;;
      --home)
        [[ $# -ge 2 ]] || al_die "--home needs a value." 2
        AL_HOME=$2
        shift
        ;;
      --home=*) AL_HOME=${1#--home=} ;;
      --marketplace)
        AL_PATH_CHOICE=marketplace AL_SOURCE_GIVEN=1
        if [[ $# -ge 2 && $2 != --* ]]; then
          AL_MARKETPLACE=$2
          shift
        fi
        ;;
      --marketplace=*)
        AL_PATH_CHOICE=marketplace AL_SOURCE_GIVEN=1
        AL_MARKETPLACE=${1#--marketplace=}
        ;;
      --team)
        [[ $# -ge 2 ]] || al_die "--team needs a value." 2
        AL_TEAM=$2
        shift
        ;;
      --team=*) AL_TEAM=${1#--team=} ;;
      --dev)
        AL_PATH_CHOICE=dev
        if [[ $# -ge 2 && $2 != --* ]]; then
          AL_CLONE=$2
          shift
        fi
        ;;
      --dev=*)
        AL_PATH_CHOICE=dev
        AL_CLONE=${1#--dev=}
        ;;
      --cmux) AL_CMUX=yes ;;
      --no-cmux) AL_CMUX=no ;;
      --prereqs | --prerequisites) AL_GOAL=prereqs ;;
      --check) AL_MODE=check ;;
      --list) [[ $AL_MODE == check ]] || AL_MODE=list ;;
      --help | -h)
        al_usage
        exit 0
        ;;
      *) al_die "Unknown option: $1 (see --help)." 2 ;;
    esac
    shift
  done
  if [[ -n $AL_NAME && ! $AL_NAME =~ $AL_NAME_PATTERN ]]; then
    al_die "\"$AL_NAME\" won't work as a name. Use letters, digits, spaces and hyphens, starting with a letter or digit." 2
  fi
  if [[ -n $AL_MARKETPLACE && ! $AL_MARKETPLACE =~ $AL_REPO_PATTERN ]]; then
    al_die "\"$AL_MARKETPLACE\" isn't a marketplace: give its GitHub repository as owner/repo, or an https URL." 2
  fi
  if [[ -n $AL_TEAM && ! $AL_TEAM =~ $AL_PLUGIN_PATTERN ]]; then
    al_die "\"$AL_TEAM\" isn't a plugin name: lowercase letters, digits and hyphens." 2
  fi
  if [[ -n $AL_TEAM && $AL_PATH_CHOICE != dev && -z $AL_MARKETPLACE ]]; then
    al_die "A team's plugin comes from the team's marketplace: add --marketplace <owner/repo>, or --dev with its clone." 2
  fi
  return 0
}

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
  if [[ $AL_MODE != guide ]]; then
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
  al_panel "A guide, not an installer" \
    "Nothing here installs or changes anything by itself. It checks this $AL_MACHINE one step at a time and shows what to do: a link to the maker's own site, or a command for you to read, copy and run yourself. Nothing needs sudo." \
    "Run it again any time. Finished steps are simply ticked."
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
    "Check this $AL_MACHINE"$'\t'"a list of what's done and what's left"
  case $AL_CHOICE in
    2) AL_GOAL=prereqs ;;
    3) AL_MODE=check ;;
  esac
}

# With agents already here, Enter stays the safe choice: checking them, never starting a new one.
al_menu_with_homes() {
  local home names="" count=${#AL_HOMES[@]} have
  for home in "${AL_HOMES[@]}"; do names="$names${names:+, }$(basename "$home")"; done
  if ((count == 1)); then have="You have one agent: $names."; else have="You have $count agents: $names."; fi
  al_choose "What would you like to do?"$'\n'"$have" \
    "Check my agents"$'\t'"fixes anything missing, then shows how to start each one" \
    "Set up a new agent"$'\t'"asks where its plugin comes from, then its name"
  [[ $AL_CHOICE != 2 ]] || AL_NEW_AGENT=1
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

# --- Versions and tools (read-only) ---------------------------------------------

al_version_of() {
  [[ $1 =~ ([0-9]+(\.[0-9]+)+) ]] && printf '%s' "${BASH_REMATCH[1]}"
}

# True when version $1 is at least $2.
al_version_ge() {
  local IFS=. i have_part need_part
  local -a have=($1) need=($2)
  for ((i = 0; i < ${#need[@]}; i++)); do
    have_part=${have[i]:-0}
    need_part=${need[i]:-0}
    have_part=${have_part%%[!0-9]*}
    need_part=${need_part%%[!0-9]*}
    ((10#${have_part:-0} > 10#${need_part:-0})) && return 0
    ((10#${have_part:-0} < 10#${need_part:-0})) && return 1
  done
  return 0
}

# Tools an installer just added are found without a new terminal: their folders join PATH here.
al_refresh_path() {
  local dir IFS=:
  for dir in $AL_TOOL_DIRS; do
    [[ -d $dir && ":$PATH:" != *":$dir:"* ]] && PATH="$PATH:$dir"
  done
  export PATH
}

# The full path when a tool isn't on the user's own PATH yet, so a shown command works in any tab.
al_tool_path() {
  local found
  found=$(command -v "$1" 2>/dev/null) || {
    printf '%s' "$1"
    return
  }
  case ":$AL_USER_PATH:" in
    *":$(dirname "$found"):"*) printf '%s' "$1" ;;
    *) al_show_path "$found" ;;
  esac
}

# A path as a command shows it: ~/… when nothing needs quoting, else the full path in single quotes,
# with any single quote inside it escaped, so a pasted command never expands or breaks on it.
al_show_path() {
  local path=$1 quote="'"
  if [[ $path =~ ^[A-Za-z0-9_./@+-]+$ ]]; then
    [[ $path == "$HOME"/* ]] && path="~/${path#"$HOME"/}"
    printf '%s' "$path"
  else
    printf "'%s'" "${path//$quote/$quote\\$quote$quote}"
  fi
}

# Sets AL_DETAIL to the version, or to "<version> is older than <floor>", which a step's card matches on.
al_meets_floor() {
  local version=$1 floor=$2
  AL_DETAIL=${version:-installed}
  [[ -z $floor ]] && return 0
  al_version_ge "${version:-0}" "$floor" && return 0
  AL_DETAIL="$version is older than $floor"
  return 1
}

# al_tool_check <tool> [floor] [version flag]: true when the tool runs and meets the floor.
al_tool_check() {
  local out
  if ! out=$("$1" "${3:---version}" 2>&1 </dev/null); then
    AL_DETAIL="not found"
    return 1
  fi
  al_meets_floor "$(al_version_of "$out")" "${2:-}"
}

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

# A pinned AGENT_HOME makes Claude Code use that home wherever it starts, so a pin at any other folder than
# this agent's sends it to the wrong brain. A pin at this agent's own folder is fine.
al_pin_problem() {
  local pin=${AGENT_HOME:-} settings="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json" where="in your shell"
  if [[ -z $pin && -f $settings ]]; then
    pin=$(sed -n 's/.*"AGENT_HOME"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$settings" | head -n 1)
    where="in your Claude Code settings"
  fi
  [[ -n $pin ]] || return 0
  pin=${pin/#\~/$HOME}
  [[ -d $1 && "$(cd "$pin" 2>/dev/null && pwd -P)" == "$(cd "$1" && pwd -P)" ]] && return 0
  printf 'AGENT_HOME is set to %s %s, so Claude Code would use that home instead of %s. Remove the pin, then run the guide again.' "$pin" "$where" "$1"
}

# A folder holding only .claude, from a run that stopped after the plugin step, counts as empty.
al_folder_has_files() {
  [[ -d $1 ]] && [[ -n "$(ls -A "$1" | grep -vxF .claude || true)" ]]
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
# that marketplace when one is named) in a home; a user-wide copy is the fallback.
al_plugin_for_home() {
  local here folder plugin market root enabled scope dev runs_on found="" fallback="" want=${2:-$AL_PLUGIN} from=${3:-}
  AL_PLUGIN_SOURCE="" AL_PLUGIN_ROOT="" AL_PLUGIN_ENABLED="" AL_PLUGIN_SCOPE="" AL_PLUGIN_DEV="" AL_PLUGIN_RUNS_ON=""
  here=$(cd "$1" 2>/dev/null && pwd -P) || return 1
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
    if al_plugin_for_home "$home" "$AL_TOP" && [[ $AL_PLUGIN_ENABLED == true && $AL_PLUGIN_DEV != true ]]; then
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

check_bun() { al_tool_check bun "$AL_MIN_BUN"; }

show_bun() {
  if [[ $AL_DETAIL == *" is older than "* ]]; then
    al_para "Bun runs the agent's tools, and the plugin needs $AL_MIN_BUN or later."
    al_box "$(al_tool_path bun) upgrade"
  else
    al_para "Bun runs the agent's tools. Copy the install line on its home page and run it."
    al_link https://bun.sh
  fi
}

# A Node already on PATH passes, however it was installed. Otherwise fnm's default Node counts, since this guide's
# own PATH predates the shell setup fnm's installer adds.
check_node() {
  local out
  al_tool_check node && return 0
  command -v fnm >/dev/null 2>&1 || return 1
  if ! out=$(fnm exec --using=default node --version 2>/dev/null </dev/null); then
    AL_DETAIL="fnm has no Node yet"
    return 1
  fi
  AL_DETAIL="$(al_version_of "$out") through fnm"
}

show_node() {
  if command -v fnm >/dev/null 2>&1; then
    al_para "fnm is installed. Install Node's long-term support release with it:"
    al_box "$(al_tool_path fnm) install --lts"
  else
    al_para "Node.js runs the tools and MCP servers that start with npx, which many packs and plugins use. fnm installs it and switches versions: follow the $AL_OS_NAME install on its page, then open a new terminal tab."
    al_link https://github.com/Schniz/fnm
  fi
}

check_claude() { al_tool_check claude "$AL_MIN_CLAUDE"; }

show_claude() {
  if [[ $AL_DETAIL == *" is older than "* ]]; then
    al_para "The plugin needs Claude Code $AL_MIN_CLAUDE or later."
    al_box "$(al_tool_path claude) update"
  else
    al_para "Claude Code is where the agent runs. Follow the $AL_OS_NAME install on its setup page; the native install is the one to pick."
    al_link https://code.claude.com/docs/en/setup
  fi
}

check_uv() { al_tool_check uv; }

check_jq() { al_tool_check jq; }

check_gh() { al_tool_check gh; }

gh_purpose() {
  if [[ $AL_PATH_CHOICE == dev ]]; then
    al_para "GitHub's command line. The agent's GitHub tools run through it: reviewing a pull request, replying to its comments, and the GitHub sweep. Skip it and those stop working."
  else
    al_para "GitHub's command line. Only the GitHub pack needs it."
  fi
}

check_poppler() { al_tool_check pdftoppm "" -v; }

# A guide's os_package <poppler|jq> shows how its system installs the tool.
show_poppler() {
  al_para "poppler lets the agent read PDFs."
  os_package poppler
}

show_jq() {
  al_para "jq reads JSON on the command line, and agents reach for it often."
  os_package jq
}

show_obsidian() {
  al_para "Obsidian reads the agent's brain: open its folder as a vault to follow the links and see the graph."
  al_link https://obsidian.md
}

show_vscode() {
  al_para "An editor for the plugin's code while you develop it."
  al_link https://code.visualstudio.com
}

show_uv() {
  al_para "uv runs the agent's Python scripts in a throwaway environment each time, so nothing on this machine gets Python packages installed. Follow the standalone install on its page."
  al_link https://docs.astral.sh/uv/getting-started/installation/
}

# --- Prepare only ---

al_prereqs_finish() {
  printf '\n'
  if ((AL_PENDING > 0)); then
    al_para "$AL_PENDING required step(s) left. Run the same line again when they're done; finished steps are skipped."
    printf '\n'
    exit 1
  fi
  al_para "Your $AL_MACHINE is ready for an agent."
  al_note "To set one up, run the guide again and choose Set up an agent$([[ ${AL_CMUX:-} == yes ]] && printf ', which also checks the Ghostty and cmux settings'). An agent from another plugin moves over with that plugin's own move command instead."
  printf '\n'
  exit 0
}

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
  if ! al_plugin_for_home "$AL_TARGET" "$plugin"; then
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
        notes+=("$name's home is set up for $behind and its plugin is $version: start $name and run /$AL_PLUGIN:upgrade.")
      fi
    fi
    if [[ -f $home/.state/secrets/.env.claude.json ]]; then billing="token"; else billing="login"; fi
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
  local home=$1 init=$2 only=${3:-} claude cd
  claude=$(al_tool_path claude)
  [[ -n $only ]] || cd="cd $(al_show_path "$home") && "
  if [[ -z $init && -f $home/.state/secrets/.env.claude.json ]]; then
    printf '%sagent' "${cd:-}"
  elif [[ -z $init ]]; then
    printf '%s%s' "${cd:-}" "$claude"
  elif [[ -n $AL_NAME ]]; then
    printf 'cd %s && %s "/%s:init name=%s"' "$(al_show_path "$home")" "$claude" "$AL_PLUGIN" "$AL_NAME"
  else
    printf 'cd %s && %s "/%s:init"' "$(al_show_path "$home")" "$claude" "$AL_PLUGIN"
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
    al_para "Ready. Start setup$([[ $AL_CMUX == yes ]] && printf ' in a cmux tab'), which asks a few questions and wakes your agent:"
    al_box "$(start_line "$AL_NEW_HOME" init)"
  else
    al_para "All set. To start an agent$([[ $AL_CMUX == yes ]] && printf ' in a cmux tab'), run its Start command in its folder. For $(basename "${AL_HOMES[0]:-}"):"
    al_box "$(start_line "${AL_HOMES[0]:-}" "")"
    al_note "A new agent: run the guide again and choose Set up a new agent."
  fi
  printf '\n'
}

# Homes on one plugin folder share its packages, so each folder is checked once.
plugin_steps_for() {
  local plugin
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

# The end of every guide.
al_agent_steps() {
  local home problem=""
  if ((AL_PENDING > 0)); then finish; fi
  # Where the plugin comes from is the machine's, so it's settled before the agent is named.
  al_resolve_source
  if [[ -n $AL_NAME || -n $AL_HOME || -n $AL_NEW_AGENT || -z ${AL_HOMES[*]+set} ]]; then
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
  os_after_agents
  finish
}

# Remembered before the refresh, so commands can tell what the user's own shell will find.
AL_USER_PATH=$PATH
# agentlayer:end
