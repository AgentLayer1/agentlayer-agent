# shellcheck shell=bash
# The guide's settings and its command line. Loaded by ../lib.sh.
AL_MIN_BUN=1.4.4
AL_MIN_CLAUDE=2.1.354
AL_MIN_CODEX=0.175.0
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
# claude or codex, for the agent being set up; a flag or a question settles it.
AL_HOST=""
# The packs whose tools this machine gets ready, comma-separated, or "none"; asked once when empty. Read from the
# environment too, so tests that aren't about packs skip the questions.
AL_PACKS=${AL_PACKS:-}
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
  --host <app>        what runs the new agent: claude (Claude Code) or codex
  --marketplace [<owner/repo>]
                      get the plugin from a marketplace (to use the agent): AgentLayer's, or one you name
  --team <plugin>     with --marketplace <owner/repo>: install your team's plugin, which brings agentlayer with it
  --dev [<folder>]    get the plugin from a local clone or fork (to develop it): of agentlayer, or of a plugin
                      built on it
  --packs <list>      get these packs' tools ready without asking: media, search, both (media,search), or none
  --check             print what's done and what's left, then stop
  --uninstall         list everything AgentLayer put on this machine, then walk through removing it
                      (with --list, only the list)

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
      --host)
        [[ $# -ge 2 ]] || al_die "--host needs a value: claude or codex." 2
        AL_HOST=$2
        shift
        ;;
      --host=*) AL_HOST=${1#--host=} ;;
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
      --packs)
        [[ $# -ge 2 ]] || al_die "--packs needs a value: media, search, media,search or none." 2
        AL_PACKS=$2
        shift
        ;;
      --packs=*) AL_PACKS=${1#--packs=} ;;
      --prereqs | --prerequisites) AL_GOAL=prereqs ;;
      --uninstall) AL_GOAL=remove ;;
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
  if [[ -n $AL_HOST && ! $AL_HOST =~ ^(claude|codex)$ ]]; then
    al_die "\"$AL_HOST\" isn't an app the guide sets up: claude or codex." 2
  fi
  if [[ -n $AL_TEAM && $AL_HOST == codex ]]; then
    al_die "A team's plugin runs in Claude Code for now: leave out --host codex." 2
  fi
  # A team's plugin settles the app, so nothing asks.
  [[ -z $AL_TEAM ]] || AL_HOST=claude
  if [[ -n $AL_MARKETPLACE && ! $AL_MARKETPLACE =~ $AL_REPO_PATTERN ]]; then
    al_die "\"$AL_MARKETPLACE\" isn't a marketplace: give its GitHub repository as owner/repo, or an https URL." 2
  fi
  if [[ -n $AL_TEAM && ! $AL_TEAM =~ $AL_PLUGIN_PATTERN ]]; then
    al_die "\"$AL_TEAM\" isn't a plugin name: lowercase letters, digits and hyphens." 2
  fi
  if [[ -n $AL_PACKS && ! $AL_PACKS =~ ^(none|(media|search)(,(media|search))*)$ ]]; then
    al_die "\"$AL_PACKS\" isn't a pack list: media, search, media,search or none." 2
  fi
  if [[ -n $AL_TEAM && $AL_PATH_CHOICE != dev && -z $AL_MARKETPLACE ]]; then
    al_die "A team's plugin comes from the team's marketplace: add --marketplace <owner/repo>, or --dev with its clone." 2
  fi
  return 0
}
# agentlayer:end
