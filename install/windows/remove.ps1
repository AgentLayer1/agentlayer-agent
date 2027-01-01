# See what AgentLayer changed, and remove it: the plugin's own footprint list, then one step per item, each shown for
# the user to run or edit. Like every step, it checks and shows; it removes nothing itself.
# Loaded by ../windows.ps1.
# --- Remove ---

$Script:RemoveDocs = 'https://agentlayer.one/docs/run/uninstall'
# The plugin's CLI, which lists the footprint.
$Script:FootprintCli = ''
# The item a step is on.
$Script:RemovalItem = $null
# A manual item ticks once its card has been shown and the user says it's done: nothing here can check it.
$Script:RemovalShown = ''
$Script:RemovalRemaining = @()

# The CLI of the plugin copy an agent here loads, else of Codex's fixed copy, else of the usual clone, else of any copy Claude Code has of it,
# whichever folder it's installed for: an agent outside the usual folder has one too.
function Find-FootprintCli([string[]]$Homes) {
  foreach ($folder in $Homes) {
    $copy = Get-PluginFor $folder
    if ($copy -and (Test-Path (Join-Path $copy.Root 'src' 'cli.ts'))) { return (Join-Path $copy.Root 'src' 'cli.ts') }
  }
  $fixed = Join-Path $Script:CodexCopy 'src' 'cli.ts'
  if (Test-Path $fixed) { return $fixed }
  $usual = Join-Path $Script:DefaultClone 'src' 'cli.ts'
  if (Test-Path $usual) { return $usual }
  $copy = Get-PluginListing (Resolve-Path $HOME).Path |
    Where-Object { $_.Plugin -eq $Script:Plugin -and $_.Root -and (Test-Path (Join-Path $_.Root 'src' 'cli.ts')) } |
    Select-Object -First 1
  if ($copy) { return (Join-Path $copy.Root 'src' 'cli.ts') }
  ''
}

# The list, or $null when it can't be read: a failed run is never an empty list. Its errors show, so a list that can't
# be read names the file; only the check on each keypress keeps quiet.
function Get-Footprint([string[]]$FootprintArgs = @(), [switch]$Quiet) {
  $out = if ($Quiet) { & bun $Script:FootprintCli footprint --json @FootprintArgs 2>$null } else { & bun $Script:FootprintCli footprint --json @FootprintArgs }
  if ($LASTEXITCODE -ne 0) { return $null }
  try { ($out -join "`n") | ConvertFrom-Json } catch { $null }
}

# Stops the guide when the list can't be read: nothing after it could be checked.
function Stop-FootprintFailed {
  Write-Para "The list couldn't be read, so nothing here can be checked. Fix what it names above, then run the guide again. The page below lists every item, to check by hand."
  Write-Link $Script:RemoveDocs
  Write-Host ''
  exit 1
}

# What can't be checked from here (Xcode's list, or every step once the plugin's folder is gone) ticks when the user
# presses Enter on its shown card: they're saying it's done. A list that fails while the plugin is still there (a file
# left half-edited) never ticks.
function Test-Removed($Item) {
  if ($Item.removal.kind -eq 'manual' -or -not (Test-Path $Script:FootprintCli)) {
    if ($Script:RemovalShown -ne $Item.id) { $Script:Detail = "can't be checked from here"; return $false }
    $Script:Detail = 'done by you'
    return $true
  }
  $found = Get-Footprint @("--id=$($Item.id)") -Quiet
  if ($null -eq $found) { $Script:Detail = "the list can't read it now: check the file you edited"; return $false }
  if (@($found.items).Count) { $Script:Detail = 'still there'; return $false }
  $Script:Detail = 'gone'
  $true
}

function Show-Removal($Item) {
  $removal = $Item.removal
  $Script:RemovalShown = $Item.id
  Write-Para $Item.why
  Write-Host ''
  if ($removal.kind -eq 'edit') {
    Write-Para "Open this file and delete what's below. AgentLayer never edits it for you."
    Write-Link $Item.path
    Write-Box @($removal.lines)
  } else {
    Write-Box @($removal.commands)
  }
  if ($removal.note) { Write-Para $removal.note }
  if ($removal.alternative) { Write-Para "Or: $($removal.alternative)" }
}

function Get-RemovalHeading($Item) {
  switch ($Item.group) {
    'agent' { "$(Split-Path $Item.home -Leaf)'s own" }
    'shared' { 'Shared by every agent' }
    'pasted' { 'Settings you pasted' }
    'leftover' { 'Left behind' }
    default { 'The plugin itself, last, since this list runs from it' }
  }
}

# One step per item of a footprint list, in its order, under a heading each time the agent or group changes.
function Invoke-RemovalSteps($Footprint) {
  $Script:RemovalRemaining = @($Footprint.remaining)
  $items = @($Footprint.items)
  if (-not $items.Count) { Write-Para 'Nothing to remove.' }
  $heading = ''
  foreach ($item in $items) {
    $Script:RemovalItem = $item
    $next = Get-RemovalHeading $item
    if ($next -ne $heading) {
      $heading = $next
      Write-Host ''
      Write-Host "  $($Script:Bold)$($Script:Primary)$heading$($Script:Reset)"
    }
    # The agent's folder is its user's files: kept unless they ask how to delete it.
    $show = $true
    if ($item.removal.kind -eq 'folder') {
      $keep = Read-Choice "Keep $(Split-Path $item.home -Leaf)'s folder?`nIt holds everything the agent knows: its memory, projects, tasks and reports." @(
        "Keep it`tyour files stay where they are",
        "Show me how to delete it`tfor when you're sure")
      $show = $keep -eq 2
      if (-not $show) { Write-Done 'Kept' $item.home }
    }
    if ($show) { $null = Invoke-Step $item.title $item.area { Test-Removed $Script:RemovalItem } { Show-Removal $Script:RemovalItem } }
  }
}

# What's left, and with one agent removed, the agents that stay.
function Complete-Removal([string[]]$FootprintArgs = @()) {
  Write-Host ''
  $footprint = if (Test-Path $Script:FootprintCli) { Get-Footprint $FootprintArgs } else { $null }
  if ($null -eq $footprint) {
    Write-Para "The list can't be read now (the plugin's folder is gone, or a settings file won't parse), so the guide can't check what's left. The page below lists every item, to check by hand."
  } else {
    $left = @($footprint.items).Count
    if ($left) { Write-Para "$left item(s) left: the ones you skipped or kept. Run the guide again any time to see them." }
    else { Write-Para 'Everything you chose is gone.' }
  }
  if ($FootprintArgs.Count -and $Script:RemovalRemaining.Count) {
    Write-Para "Still here: $(($Script:RemovalRemaining | ForEach-Object { Split-Path $_ -Leaf }) -join ', '). What the agents share stays until the last one goes."
  }
  Write-Para 'Tools you installed along the way (Bun, Node, your agent CLIs, apps) are yours to keep: other software may use them.'
  Write-Link $Script:RemoveDocs
  Write-Host ''
  exit 0
}

# Lists everything AgentLayer put on this PC, then, with someone at the keyboard, walks through removing one agent or
# all of it. Exits when done.
function Invoke-Remove([string[]]$Homes = @()) {
  Write-Panel 'A list, not an uninstaller' @(
    "Nothing here removes anything by itself. It lists what AgentLayer put on this PC, then shows each command for you to run yourself. Your agents' folders stay unless you choose to delete one.",
    "Run it again any time. What's gone is simply ticked."
  )
  Write-Host ''
  Update-GuidePath
  $Script:FootprintCli = if (Get-Command bun -ErrorAction SilentlyContinue) { Find-FootprintCli $Homes } else { '' }
  if (-not $Script:FootprintCli) {
    Write-Para 'The list comes from the plugin itself, and this PC has no copy of it that runs, or no Bun to run it. The docs list every item and how to remove it by hand:'
    Write-Link $Script:RemoveDocs
    Write-Host ''
    exit 0
  }
  & bun $Script:FootprintCli footprint --no-banner | Out-Host
  if ($LASTEXITCODE -ne 0) { Stop-FootprintFailed }
  if ($Script:Mode -ne 'guide') { exit 0 }
  # The agents to pick from are the list's own: it finds agents outside the usual folder too.
  $footprint = Get-Footprint
  if ($null -eq $footprint) { Stop-FootprintFailed }
  $listed = @($footprint.homes)
  $options = @("Just the list`tstop here; nothing is removed")
  if ($listed.Count) { $options += "Remove one agent`tits own items; what the agents share stays while one is left" }
  $options += "Remove AgentLayer from this PC`tevery agent, then what they share"
  $choice = Read-Choice 'What would you like to do?' $options
  if ($choice -eq 1) { Stop-Guide }
  $footprintArgs = @()
  if ($choice -eq 2 -and $listed.Count) {
    $picked = $listed[0]
    if ($listed.Count -gt 1) {
      $which = Read-Choice 'Which agent?' @($listed | ForEach-Object { "$(Split-Path $_ -Leaf)`t$_" })
      $picked = $listed[$which - 1]
    }
    $footprintArgs = @("--home=$picked")
    $footprint = Get-Footprint $footprintArgs
    if ($null -eq $footprint) { Stop-FootprintFailed }
  }
  Invoke-RemovalSteps $footprint
  Complete-Removal $footprintArgs
}
# agentlayer:end
