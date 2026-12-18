
# AgentLayer: start Claude with scoped billing
agent() {
  local launch="$PWD/.state/secrets/launch.js" legacy="$PWD/.state/secrets/.env.claude.json" settings=""
  if [ -f "$launch" ]; then
    settings=$(bun --config=/dev/null "$launch") || return 1
  elif [ -f "$legacy" ]; then
    settings=$legacy
  fi
  if [ -n "$settings" ]; then claude --settings "$settings" "$@"; else claude "$@"; fi
}
