
# AgentLayer: start Claude, or Codex with --codex, on this agent's own account, or Antigravity with --agy
function agent {
  $rest = @($args | Select-Object -Skip 1)
  if ($args[0] -eq "--agy") { agy @rest; return }
  if ($args[0] -eq "--codex") {
    $record = Get-ChildItem -Path (Join-Path $HOME '.local/state/agentlayer/*.codex/agent-home') -ErrorAction SilentlyContinue |
      Where-Object { (Get-Content -LiteralPath $_.FullName -Encoding utf8 -TotalCount 1) -eq $PWD.ProviderPath } |
      Select-Object -First 1
    if (-not $record) {
      [Console]::Error.WriteLine('agent: no Codex account of its own for this folder, so this is your main one')
      codex @rest
      return
    }
    $before = $env:CODEX_HOME
    try {
      $env:CODEX_HOME = $record.DirectoryName
      codex --no-daemon -c cli_auth_credentials_store=auto @rest
    } finally { $env:CODEX_HOME = $before }
    return
  }
  $launch = Join-Path $PWD '.state/secrets/launch.js'
  $legacy = Join-Path $PWD '.state/secrets/.env.claude.json'
  $settings = ''
  if (Test-Path $launch) {
    $settings = bun $launch
    if ($LASTEXITCODE) { return }
  } elseif (Test-Path $legacy) {
    $settings = $legacy
  }
  if ($settings) { claude --settings $settings @args } else { claude @args }
}
