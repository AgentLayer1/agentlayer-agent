
# AgentLayer: start Claude, or Codex with --codex, on this agent's own account, or Antigravity with --agy
agent() {
  if [ "${1:-}" = "--agy" ]; then
    shift
    agy "$@"
    return
  fi
  if [ "${1:-}" = "--codex" ]; then
    shift
    local record=""
    record=$(find -H "$HOME/.local/state/agentlayer" -maxdepth 2 -path "*.codex/agent-home" -exec grep -lxF -- "$(env pwd -P)" {} \; 2>/dev/null || true)
    if [ -n "$record" ]; then
      CODEX_HOME="${record%/agent-home}" codex --no-daemon -c cli_auth_credentials_store=auto "$@"
    else
      echo "agent: no Codex account of its own for this folder, so this is your main one" >&2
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
