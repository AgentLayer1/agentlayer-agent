
# AgentLayer: start Claude, or Codex with --codex, on this agent's own account
agent() {
  if [ "${1:-}" = "--codex" ]; then
    shift
    if [ -d "$PWD/.codex/account" ]; then
      CODEX_HOME="$PWD/.codex/account" codex -c cli_auth_credentials_store=auto "$@"
    else
      codex "$@"
    fi
    return
  fi
  local launch="$PWD/.state/secrets/launch.js" legacy="$PWD/.state/secrets/.env.claude.json" settings=""
  if [ -f "$launch" ]; then
    settings=$(bun --config=/dev/null "$launch") || return 1
  elif [ -f "$legacy" ]; then
    settings=$legacy
  fi
  if [ -n "$settings" ]; then claude --settings "$settings" "$@"; else claude "$@"; fi
}
