# Why a separately named function rather than the alternatives, each of which failed under cmux:
# an exported token var is stripped by cmux's wrapper, a `claude()` function is reinstalled over
# by cmux's first-prompt hook, a `claude` script on PATH hands Claude Code two `--settings` (only
# one is kept), and `apiKeyHelper` authenticates but bills as API usage.
# Claude with subscription segmentation
agent() {
  local s=$PWD/.state/secrets/.env.claude.json
  [[ -f $s ]] && set -- --settings "$s" "$@"
  claude "$@"
}
