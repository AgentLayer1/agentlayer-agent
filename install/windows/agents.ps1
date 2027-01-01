# The agents table and the finish: each agent's plugin and how to start it.
# Loaded by ../windows.ps1.
function Get-JsonField([string]$File, [string]$Field) {
  [string](Read-Json $File).$Field
}

function Get-Launcher([string]$Folder) {
  if ((Get-HostOf $Folder) -eq 'codex') { return Get-CodexLauncher $Folder }
  # A home with its own Claude subscription starts with the agent launcher, which passes that file to Claude Code.
  if (Test-Path (Join-Path $Folder '.state' 'secrets' '.env.claude.json')) { 'agent' } else { Format-Tool 'claude' }
}

function Test-Behind([string]$Have, [string]$Want) {
  try { [version]$Have -lt [version]$Want } catch { $false }
}

# Rows are string arrays, the first the header.
function Write-Table([object[]]$Rows) {
  $widths = @(0..($Rows[0].Count - 1) | ForEach-Object { $column = $_; ($Rows | ForEach-Object { $_[$column].Length } | Measure-Object -Maximum).Maximum })
  $rule = ('  +' + (($widths | ForEach-Object { '-' * ($_ + 2) }) -join '+') + '+')
  Write-Host $rule -ForegroundColor DarkGray
  for ($row = 0; $row -lt $Rows.Count; $row++) {
    $cells = for ($column = 0; $column -lt $widths.Count; $column++) { $Rows[$row][$column].PadRight($widths[$column]) }
    Write-Host ('  | ' + ($cells -join ' | ') + ' |')
    if ($row -eq 0) { Write-Host $rule -ForegroundColor DarkGray }
  }
  Write-Host $rule -ForegroundColor DarkGray
}

# Read fresh, so a fix made at a step shows here.
function Write-AgentsTable([string[]]$Homes) {
  $rows = @(, @('Agent', 'Folder', 'Plugin', 'Billing', 'Start'))
  $notes = @()
  foreach ($folder in $Homes) {
    $name = Split-Path $folder -Leaf
    $Script:Listing = $null
    $teamLabel = ''
    $base = ''
    $top = Get-TopPlugin $folder
    if ($top -ne $Script:Plugin) {
      $teamCopy = Get-PluginFor $folder $top
      $teamVersion = if (-not $teamCopy) { '' } elseif (-not $teamCopy.Enabled) { 'turned off' } else { Get-JsonField (Join-Path $teamCopy.Root '.claude-plugin' 'plugin.json') 'version' }
      $teamLabel = "$top $(if ($teamVersion) { $teamVersion } else { 'installed' }) + $($Script:Plugin) "
      if ($teamCopy) { $base = $teamCopy.RunsOn }
    }
    # A team agent's agentlayer is the copy its plugin runs on, the one the check reads, not whichever is listed first.
    $found = Get-PluginFor $folder $Script:Plugin $base
    $plugin = if (-not $found) { 'not installed' }
      elseif (-not $found.Enabled) { 'turned off' }
      elseif (-not (Test-Packages $found.Root)) { 'no packages' }
      else {
        $version = Get-JsonField (Join-Path $found.Root '.claude-plugin' 'plugin.json') 'version'
        $behind = Get-JsonField (Join-Path $folder '.state' 'version.json') 'templateVersion'
        if ($version -and $behind -and (Test-Behind $behind $version)) {
          $notes += "$name's home is set up for $behind and its plugin is $($version): start $name and run $(Format-Skill (Get-HostOf $folder) 'upgrade')."
        } elseif ($found.Codex -and -not $found.Dev -and $version -and (Test-Behind $version $found.Codex.version)) {
          $notes += "Codex has $($found.Codex.version) and $name runs $($version): start $name and run $(Format-Skill 'codex' 'upgrade')."
        }
        $label = if ($version) { $version } else { 'installed' }
        if ($found.Dev) { "$label (dev)" } else { $label }
      }
    $billing = if ((Get-HostOf $folder) -eq 'codex') { if (Test-CodexAccount $folder) { 'own account' } else { 'login' } }
      elseif (Test-Path (Join-Path $folder '.state' 'secrets' '.env.claude.json')) { 'token' }
      else { 'login' }
    $rows += , @($name, $folder, "$teamLabel$plugin", $billing, (Get-Launcher $folder))
  }
  Write-Host ''
  Write-Host "  $($Script:Bold)Your agents$($Script:Reset)"
  Write-Host ''
  Write-Table $rows
  foreach ($note in $notes) { Write-Host ''; Write-Para $note }
}

function Complete-Guide([string]$NewHome = '', [string[]]$Homes = @()) {
  if ($Script:ShowAgents.Count) { Write-AgentsTable $Script:ShowAgents }
  Write-Host ''
  if ($Script:Pending -gt 0) {
    Write-Para "$($Script:Pending) required step(s) left. Run the same line again when they're done; finished steps are skipped."
    Write-Host ''
    exit 1
  }
  if ($Script:Mode -eq 'check') { Write-Para "Everything's set up."; Write-Host ''; exit 0 }
  if ($NewHome) {
    $onCodex = $Script:App -eq 'codex'
    # Setup walks the packs the guide got ready first; with none picked it offers them all as usual.
    $picked = if ($Script:SelectedPacks -and $Script:SelectedPacks -ne 'none') { " packs=$($Script:SelectedPacks)" } else { '' }
    $init = "$(Format-Skill $Script:App 'init')$(if ($Name) { " name=$Name" })$picked"
    Write-Para 'Ready. Start setup, which asks a few questions and wakes your agent:'
    # In single quotes, since PowerShell reads the $ of a Codex skill in double ones.
    Write-Box @("Set-Location $(Format-Path $NewHome); $(Format-Tool $(if ($onCodex) { 'codex' } else { 'claude' })) '$init'")
    if ($onCodex) {
      Write-Para "Codex first asks whether you trust this folder, then lists the agent's hooks, which load its memory and save each session. Check that they all run src/cli.ts from the plugin above, and trust them. Setup starts after that."
    }
  } else {
    Write-Para "All set. To start an agent, run its Start command in its folder. For $(Split-Path $Homes[0] -Leaf):"
    Write-Box @("Set-Location $(Format-Path $Homes[0]); $(Get-Launcher $Homes[0])")
    Write-Para 'A new agent: run the guide again and choose Set up a new agent.'
  }
  Write-Host ''
  exit 0
}
# agentlayer:end
