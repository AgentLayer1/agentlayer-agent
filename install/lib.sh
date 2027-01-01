# shellcheck shell=bash
# The setup guides' shared parts. A guide only looks: everything here reads, prints or asks.
# Nothing installs, creates, downloads or launches; the user runs every command the guide shows.
# Written for bash 3.2, the bash a fresh Mac runs `curl … | bash` with.
# The parts live in lib/, loaded in this order; install.sh downloads the same list.

AL_LIB_MODULES=(core look ask tools steps homes codex plan agent remove)
for al_module in "${AL_LIB_MODULES[@]}"; do
  # shellcheck source=/dev/null
  source "$(dirname "${BASH_SOURCE[0]}")/lib/$al_module.sh"
done
unset al_module
# agentlayer:end
