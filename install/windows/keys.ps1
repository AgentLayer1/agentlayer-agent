# Keys, questions and the welcome menu.
# Loaded by ../windows.ps1.
# --- Keys ---

function Read-GuideKey {
  if ([Console]::IsInputRedirected) {
    $code = [Console]::In.Read()
    if ($code -lt 0) { return $null }
    $char = [char]$code
    if ($char -eq "`r" -or $char -eq "`n") { return '' }
    return [string]$char
  }
  $key = [Console]::ReadKey($true)
  if ($key.Key -eq 'Enter') { return '' }
  return [string]$key.KeyChar
}

# A question's first line, marked so it stands apart from the checklist; any further lines are its explanation.
function Write-Question([string]$Question) {
  $lines = @($Question -split "`n")
  Write-Host ''
  Write-Host "  $($Script:Primary)$($Script:Ask)$($Script:Reset)  $($Script:Bold)$($lines[0])$($Script:Reset)"
  $lines | Select-Object -Skip 1 | ForEach-Object { Write-Host "  $($Script:Rail)  $_" -ForegroundColor DarkGray }
}

function Write-Rail { Write-Host "  $($Script:Rail)" -ForegroundColor DarkGray }

# The line a question waits on, closing its block.
function Write-Prompt([string]$Text) { Write-Host "  $($Script:End)  $Text " -ForegroundColor DarkGray -NoNewline }

# The picked option's number, the first being the default, and q quits the guide. Up to 9. An option is
# "label`tdetail"; the details line up in a dimmed column.
function Read-Choice([string]$Question, [string[]]$Options) {
  if ($Script:Mode -ne 'guide') { return 1 }
  $rows = @($Options | ForEach-Object { , @($_ -split "`t", 2) })
  $width = ($rows | ForEach-Object { $_[0].Length } | Measure-Object -Maximum).Maximum
  Write-Question $Question
  Write-Rail
  for ($i = 0; $i -lt $rows.Count; $i++) {
    Write-Host "  $($Script:Rail)  " -ForegroundColor DarkGray -NoNewline
    Write-Host "$($Script:Bold)$($Script:Accent)$($i + 1)$($Script:Reset)  $($rows[$i][0].PadRight($width))   " -NoNewline
    Write-Host $(if ($rows[$i].Count -gt 1) { $rows[$i][1] } else { '' }) -ForegroundColor DarkGray
  }
  Write-Rail
  Write-Prompt "Choose $(if ($Options.Count -eq 2) { '1 or 2' } else { "1-$($Options.Count)" }) (Enter for 1, q to quit):"
  while ($true) {
    $key = Read-GuideKey
    if ($null -eq $key -or $key -eq '') { Write-Host '1'; return 1 }
    if ($key -eq 'q') { Write-Host 'q'; Stop-Guide }
    if ($key -match '^[1-9]$' -and [int]$key -le $Options.Count) { Write-Host $key; return [int]$key }
  }
}

# Asked only when the parameters haven't already said what to do. Returns agent, new, prereqs, check or remove.
# With agents already here, Enter stays the safe choice: checking them, never starting a new one.
function Read-Menu([string[]]$Homes = @()) {
  $remove = "See what AgentLayer changed, and remove it`tlists it all first; you run each step"
  if ($Homes.Count) {
    $names = ($Homes | ForEach-Object { Split-Path $_ -Leaf }) -join ', '
    $have = if ($Homes.Count -eq 1) { "You have one agent: $names." } else { "You have $($Homes.Count) agents: $names." }
    $choice = Read-Choice "What would you like to do?`n$have" @(
      "Check my agents`tfixes anything missing, then shows how to start each one",
      "Set up a new agent`tasks where its plugin comes from, then its name",
      $remove)
    return @('agent', 'new', 'remove')[$choice - 1]
  }
  $choice = Read-Choice 'What would you like to do?' @(
    "Set up an agent`tthe tools, then the agent's folder and plugin",
    "Prepare this PC`tonly the apps and tools, ready for an agent later",
    "Check this PC`ta list of what's done and what's left",
    $remove)
  @('agent', 'prereqs', 'check', 'remove')[$choice - 1]
}

# A typed answer, the default when left empty. The prompt line shows the hint in brackets, or "Enter for <default>"
# when there's a default.
function Read-Answer([string]$Question, [string]$Default, [string]$Hint = '') {
  if ($Script:Mode -ne 'guide') { return $Default }
  if ($Default) { $Hint = "Enter for $Default" }
  Write-Question $Question
  Write-Prompt $(if ($Hint) { "($Hint)" } else { '' })
  $reply = if ([Console]::IsInputRedirected) { [Console]::In.ReadLine() } else { Read-Host }
  # With no default to fall back on, a closed input would ask forever.
  if ($null -eq $reply -and -not $Default) { Stop-Guide }
  if ($reply) { return $reply }
  return $Default
}

function Stop-Guide {
  Write-Host ''
  Write-Host '  Stopped here. Run the same line again any time: finished steps are skipped.'
  Write-Host ''
  exit 0
}
# agentlayer:end
