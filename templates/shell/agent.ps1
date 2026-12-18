
# AgentLayer: start Claude with scoped billing
function agent {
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
