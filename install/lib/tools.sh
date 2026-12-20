# shellcheck shell=bash
# Versions and tools, read-only: each tool's check and what to show when it's missing. Loaded by ../lib.sh.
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
  al_para "uv runs the agent's Python scripts in a throwaway environment each time, so nothing on this machine gets Python packages installed.$(al_has_pack media && printf ' The Media pack runs the latest yt-dlp through it to read YouTube links.') Follow the standalone install on its page."
  al_link https://docs.astral.sh/uv/getting-started/installation/
}

check_ffmpeg() { al_tool_check ffmpeg "" -version; }

show_ffmpeg() {
  al_para "ffmpeg pulls screenshots out of a video, and the audio out of a YouTube video to transcribe it."
  os_package ffmpeg
}

# Done once an agent here already holds a key: the account exists. A new one's key goes in during setup.
check_perplexity() {
  local home
  for home in ${AL_HOMES[@]+"${AL_HOMES[@]}"}; do
    if grep -qE '^PERPLEXITY_API_KEY=.+' "$home/.state/secrets/.env" 2>/dev/null; then
      AL_DETAIL="a key in $(basename "$home")"
      return 0
    fi
  done
  AL_DETAIL="the key goes in during setup"
  return 1
}

show_perplexity() {
  al_para "Sign up at Perplexity, open its API settings, add API credits (billed per use, apart from any Perplexity subscription) and generate a key. Keep it handy: setup shows where it goes, and never asks for it in chat."
  al_link https://perplexity.ai/settings/api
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
  al_note "To set one up, run the guide again and choose Set up an agent$([[ ${AL_WORKSTATION:-} == cmux ]] && printf ', which also checks the Ghostty and cmux settings'). An agent from another plugin moves over with that plugin's own move command instead."
  printf '\n'
  exit 0
}
# agentlayer:end
