# The Windows setup guide, started by install.ps1 in PowerShell 7. It checks each step and shows what
# to do; the user runs every command. Rerunning it is always safe: finished steps are ticked and skipped.
# Dot-sourcing it loads the functions without running the guide, which is how its tests drive it.
# -Repo names a marketplace other than AgentLayer's (and implies -Marketplace); -Team the plugin to install from it.
param(
  [string]$Name = '',
  [string]$HomeFolder = '',
  [switch]$Marketplace,
  [string]$Repo = '',
  [string]$Team = '',
  [switch]$Dev,
  [string]$Clone = '',
  [switch]$Prereqs,
  [switch]$Check,
  [switch]$List
)

$Script:MinBun = '1.4.4'
$Script:MinClaude = '2.1.314'
$Script:NamePattern = '^[A-Za-z0-9][A-Za-z0-9 -]*$'
$Script:Plugin = 'agentlayer'
$Script:DevMarketplace = 'agentlayer-dev'
$Script:MarketplaceName = 'agentlayer'
$Script:MarketplaceRepo = 'AgentLayer1/agentlayer-agent-marketplace'
$Script:PluginPattern = '^[a-z0-9][a-z0-9-]*$'
$Script:RepoPattern = '^([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+|https://\S+)$'
$Script:Docs = 'https://agentlayer.one/docs/getting-started/install'
$Script:AgentsDir = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Agents'
$Script:DefaultClone = Join-Path $HOME 'Developer' 'agentlayer-agent'

$Script:Mode = 'guide'
# agent (set one up) or prereqs (only the apps and tools); empty until a parameter or the welcome menu picks.
$Script:Goal = ''
$Script:Pending = 0
$Script:PathChoice = ''
$Script:CloneFolder = ''
$Script:Listing = $null
$Script:ListingFor = ''
$Script:PathFromHome = $false
$Script:NewAgent = $false
# Where the plugin comes from, settled once (see New-Plan).
$Script:Chosen = $null
# Set while the agents' own checks run: a passing one stays off the list, which is the machine's, and shows in the table.
$Script:Quiet = $false
$Script:ShowAgents = @()

# --- The look ---

# Oppi's colors and banner, copies of the plugin's (src/shared/persona.ts, src/hooks/banner.ts): the guide runs
# before any agent exists, so it wears the ones a new agent wakes up with. Plain when the output isn't a console.
$Script:DefaultName = 'Oppi'
$Script:ColorPrimary = '#B456A8'
$Script:ColorAccent = '#3BAA70'
$Script:Wordmark = @(' ╔═╗ ╔═╗ ╔═╗ ╔╗╔ ╔╦╗', ' ╠═╣ ║ ╦ ║╣  ║║║  ║ ', ' ╩ ╩ ╚═╝ ╚═╝ ╝╚╝  ╩ ')
$Script:Color = -not ([Console]::IsOutputRedirected -or $env:NO_COLOR)
function Get-Rgb([int]$Red, [int]$Green, [int]$Blue) { if ($Script:Color) { "$([char]27)[38;2;$Red;$Green;$($Blue)m" } else { '' } }
function Get-Channels([string]$Hex) { 1, 3, 5 | ForEach-Object { [Convert]::ToInt32($Hex.Substring($_, 2), 16) } }
$accentChannels = @(Get-Channels $Script:ColorAccent)
$Script:Accent = Get-Rgb @accentChannels
$primaryChannels = @(Get-Channels $Script:ColorPrimary)
$Script:Primary = Get-Rgb @primaryChannels
$Script:Ask = [char]0x25C6
$Script:Rail = [char]0x2502
$Script:End = [char]0x2514
$Script:Bold = if ($Script:Color) { "$([char]27)[1m" } else { '' }
$Script:Reset = if ($Script:Color) { "$([char]27)[0m" } else { '' }

# The wordmark shades from orchid to a lighter pink, line by line.
function Write-Banner([string]$Title) {
  Write-Host ''
  $red, $green, $blue = Get-Channels $Script:ColorPrimary
  for ($i = 0; $i -lt $Script:Wordmark.Count; $i++) {
    Write-Host "  $($Script:Bold)$(Get-Rgb ($red + 26 * $i) ($green + 18 * $i) ($blue + 15 * $i))$($Script:Wordmark[$i])$($Script:Reset)"
  }
  Write-Host "   $($Script:Bold)$($Script:Accent)===$($Script:DefaultName.ToUpper())=== $([char]::ConvertFromUtf32(0x1F419))$($Script:Reset)"
  Write-Host ''
  Write-Host "   $($Script:Bold)$Title$($Script:Reset) " -NoNewline
  Write-Host '· agentlayer.one/oppi' -ForegroundColor DarkGray
  Write-Host ''
}

# A box with a title in its top edge, for what a reader should take in before anything else.
function Write-Panel([string]$Title, [string[]]$Paragraphs) {
  $width = 72
  $inner = $width - 4
  $edge = { param($Text) Write-Host "  $($Script:Accent)$Text$($Script:Reset)" }
  & $edge ("╭─ $($Script:Reset)$($Script:Bold)$Title$($Script:Reset)$($Script:Accent) " + ('─' * ($width - $Title.Length - 5)) + '╮')
  $first = $true
  foreach ($paragraph in $Paragraphs) {
    if (-not $first) { & $edge ('│' + (' ' * ($width - 2)) + '│') }
    $first = $false
    $lines = @()
    $line = ''
    foreach ($word in ($paragraph -split ' ')) {
      if ($line -and ($line.Length + $word.Length + 1) -gt $inner) { $lines += $line; $line = $word }
      else { $line = if ($line) { "$line $word" } else { $word } }
    }
    if ($line) { $lines += $line }
    foreach ($text in $lines) {
      Write-Host "  $($Script:Accent)│$($Script:Reset) $($text.PadRight($inner)) $($Script:Accent)│$($Script:Reset)"
    }
  }
  & $edge ('╰' + ('─' * ($width - 2)) + '╯')
}

function Write-Done([string]$Title, [string]$Detail) {
  Write-Host '  ' -NoNewline
  Write-Host "$($Script:Accent)$([char]0x2713)$($Script:Reset)" -NoNewline
  Write-Host " $Title" -NoNewline
  if ($Detail) { Write-Host " · $Detail" -ForegroundColor DarkGray } else { Write-Host '' }
}

function Write-Todo([string]$Title, [string]$Detail) {
  Write-Host '  ' -NoNewline
  Write-Host ([char]0x25CB) -ForegroundColor Yellow -NoNewline
  Write-Host " $Title" -NoNewline
  Write-Host " · $Detail" -ForegroundColor DarkGray
}

function Write-Para([string]$Text) {
  $width = 72
  $line = ''
  foreach ($word in ($Text -split ' ')) {
    if (($line.Length + $word.Length + 1) -gt $width -and $line) {
      Write-Host "    $line"
      $line = $word
    } else {
      $line = if ($line) { "$line $word" } else { $word }
    }
  }
  if ($line) { Write-Host "    $line" }
}

function Write-Link([string]$Url) {
  $Script:Link = $Url
  Write-Host "    -> $Url" -ForegroundColor Cyan
}

function Write-Box([string[]]$Lines) {
  $width = ($Lines | Measure-Object -Property Length -Maximum).Maximum
  Write-Host ('    +' + ('-' * ($width + 2)) + '+') -ForegroundColor DarkGray
  foreach ($line in $Lines) {
    Write-Host '    | ' -ForegroundColor DarkGray -NoNewline
    Write-Host $line.PadRight($width) -ForegroundColor White -NoNewline
    Write-Host ' |' -ForegroundColor DarkGray
  }
  Write-Host ('    +' + ('-' * ($width + 2)) + '+') -ForegroundColor DarkGray
  $Script:Command = $Lines -join "`n"
}

function Write-CardTitle([string]$Title, [string]$Kind, [string]$Detail) {
  Write-Host ''
  Write-Host "  -- $Title " -NoNewline
  Write-Host $Kind -ForegroundColor DarkGray
  if ($Detail) {
    Write-Host '  ' -NoNewline
    Write-Host ([char]0x25CB) -ForegroundColor Yellow -NoNewline
    Write-Host " $Detail"
  }
  Write-Host ''
}

# --- Versions, tools and PATH (read-only) ---

function Get-Version([string]$Text) {
  if ($Text -match '(\d+(\.\d+)+)') { return $Matches[1] }
  return ''
}

function Test-VersionAtLeast([string]$Have, [string]$Need) {
  $haveParts = @($Have -split '\.' | ForEach-Object { [int]($_ -replace '\D.*$', '0') })
  $needParts = @($Need -split '\.' | ForEach-Object { [int]($_ -replace '\D.*$', '0') })
  for ($i = 0; $i -lt $needParts.Count; $i++) {
    $part = if ($i -lt $haveParts.Count) { $haveParts[$i] } else { 0 }
    if ($part -gt $needParts[$i]) { return $true }
    if ($part -lt $needParts[$i]) { return $false }
  }
  return $true
}

# Read from the registry, so tools an installer just added are found without a new window.
function Get-RegistryPath {
  @([Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User')) -join ';'
}

# Rebuilt from the PATH the guide started with each time, so it never grows step by step.
$Script:StartPath = $env:Path
function Update-GuidePath {
  $bunBin = Join-Path $HOME '.bun' 'bin'
  $env:Path = (@((Get-RegistryPath), $bunBin, $Script:StartPath) | Where-Object { $_ }) -join ';'
}

function Test-Tool([string]$Tool, [string]$Floor = '') {
  $found = Get-Command $Tool -ErrorAction SilentlyContinue
  if (-not $found) {
    $Script:Detail = 'not found'
    return $false
  }
  $version = Get-Version ((& $Tool --version 2>$null) -join ' ')
  $Script:Detail = if ($version) { $version } else { 'installed' }
  if ($Floor -and -not (Test-VersionAtLeast $version $Floor)) {
    $Script:Detail = "$version is older than $Floor"
    return $false
  }
  return $true
}

# A Node already on PATH passes, however it was installed. Otherwise fnm's default Node counts, since this guide's
# own PATH predates the profile setup fnm's page has you add.
function Test-Node {
  if (Test-Tool 'node') { return $true }
  if (-not (Get-Command 'fnm' -ErrorAction SilentlyContinue)) { return $false }
  $version = Get-Version ((& fnm exec --using=default node --version 2>$null) -join ' ')
  if (-not $version) {
    $Script:Detail = 'fnm has no Node yet'
    return $false
  }
  $Script:Detail = "$version through fnm"
  return $true
}

function Test-App([string]$Path) {
  $Script:Detail = if (Test-Path $Path) { 'installed' } else { 'not installed' }
  Test-Path $Path
}

function Test-Windows { [bool]$IsWindows }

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

# Asked only when the parameters haven't already said what to do. Returns agent, new, prereqs or check.
# With agents already here, Enter stays the safe choice: checking them, never starting a new one.
function Read-Menu([string[]]$Homes = @()) {
  if ($Homes.Count) {
    $names = ($Homes | ForEach-Object { Split-Path $_ -Leaf }) -join ', '
    $have = if ($Homes.Count -eq 1) { "You have one agent: $names." } else { "You have $($Homes.Count) agents: $names." }
    $choice = Read-Choice "What would you like to do?`n$have" @(
      "Check my agents`tfixes anything missing, then shows how to start each one",
      "Set up a new agent`tasks where its plugin comes from, then its name")
    return @('agent', 'new')[$choice - 1]
  }
  $choice = Read-Choice 'What would you like to do?' @(
    "Set up an agent`tthe tools, then the agent's folder and plugin",
    "Prepare this PC`tonly the apps and tools, ready for an agent later",
    "Check this PC`ta list of what's done and what's left")
  @('agent', 'prereqs', 'check')[$choice - 1]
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

# --- Steps ---

# Invoke-Step <title> <required|recommended|optional> <check> <show>: a check sets $Script:Detail and
# returns $true when done; a show prints what to do, with Write-Link (o) and Write-Box (c).
function Invoke-Step([string]$Title, [string]$Kind, [scriptblock]$Check, [scriptblock]$Show) {
  Update-GuidePath
  $Script:Detail = ''
  if (& $Check) {
    if (-not $Script:Quiet) { Write-Done $Title $Script:Detail }
    return $true
  }
  if ($Script:Mode -eq 'check') {
    Write-Todo $Title "$Kind · $($Script:Detail)"
    if ($Kind -eq 'required') { $Script:Pending++ }
    return $false
  }
  $Script:Link = ''
  $Script:Command = ''
  if ($Kind -eq 'optional' -and $Script:Mode -eq 'guide') {
    & $Show *> $null
    Write-Todo $Title "optional · $($Script:Link)"
    return $false
  }
  Write-CardTitle $Title $Kind $Script:Detail
  & $Show
  if ($Script:Mode -eq 'list') {
    if ($Kind -eq 'required') { $Script:Pending++ }
    return $false
  }
  return Wait-Step $Kind $Check $Show
}

function Write-Keys([string]$Kind) {
  $keys = @()
  if ($Script:Link) { $keys += '[o] open link' }
  if ($Script:Command) { $keys += '[c] copy' }
  $keys += '[t] terminal here', '[Enter] check'
  if ($Kind -ne 'required') { $keys += '[s] skip' }
  $keys += '[q] quit'
  Write-Host ''
  Write-Host ('  ' + ($keys -join '   ')) -ForegroundColor DarkGray
}

# After the user acted, so the plugin list is read again too.
function Test-Again([scriptblock]$Check) {
  Update-GuidePath
  $Script:Listing = $null
  if (& $Check) { Write-Done 'Done' $Script:Detail; return $true }
  Write-Host "  Not yet: $($Script:Detail)" -ForegroundColor Red
  $false
}

# A failed re-check redraws the step: the user may have moved it to another unfinished state with another fix.
function Show-Again([scriptblock]$Show, [string]$Kind) {
  $Script:Link = ''
  $Script:Command = ''
  Write-Host ''
  & $Show
  Write-Keys $Kind
}

function Wait-Step([string]$Kind, [scriptblock]$Check, [scriptblock]$Show) {
  Write-Keys $Kind
  while ($true) {
    $key = Read-GuideKey
    if ($null -eq $key) { Stop-Guide }
    switch ($key) {
      '' { if (Test-Again $Check) { return $true }; Show-Again $Show $Kind }
      'o' { if ($Script:Link) { Start-Process $Script:Link } }
      'c' { if ($Script:Command) { Set-Clipboard -Value $Script:Command; Write-Host '    Copied.' -ForegroundColor Green } }
      't' {
        Write-Host ''
        Write-Host '    Your shell, here. Run the command, then type exit to come back.' -ForegroundColor DarkGray
        & pwsh -NoLogo
        if (Test-Again $Check) { return $true }
        Show-Again $Show $Kind
      }
      's' {
        if ($Kind -ne 'required') { Write-Host '    Skipped.' -ForegroundColor DarkGray; return $false }
        Write-Host '    This one is required: the agent needs it.' -ForegroundColor DarkGray
      }
      'q' { Stop-Guide }
    }
  }
}

# --- Homes and the plugin (read-only) ---

function Get-HomePlugin([string]$Folder) {
  $version = Join-Path $Folder '.state' 'version.json'
  if (-not (Test-Path $version)) { return '' }
  try { return [string](Get-Content $version -Raw | ConvertFrom-Json).plugin } catch { return '' }
}

function Find-Homes {
  if (-not (Test-Path $Script:AgentsDir)) { return @() }
  @(Get-ChildItem -Directory $Script:AgentsDir | Where-Object { (Get-HomePlugin $_.FullName) -eq $Script:Plugin } | ForEach-Object { $_.FullName })
}

function Read-Json([string]$File) {
  try { Get-Content $File -Raw -ErrorAction Stop | ConvertFrom-Json } catch { $null }
}

function Get-RealPath([string]$Folder) {
  $found = Resolve-Path $Folder -ErrorAction SilentlyContinue
  if ($found) { $found.Path } else { $Folder }
}

function Test-SameFolder([string]$First, [string]$Second) {
  $First -and $Second -and (Get-RealPath $First) -eq (Get-RealPath $Second)
}

# A marketplace entry's agentlayer dependency, written as a bare name or as an object, as an object; $null without one.
function Find-BaseDependency($Entry) {
  @($Entry.dependencies | ForEach-Object {
      if ($_ -is [string]) { $name, $market = $_.Split('@', 2); [pscustomobject]@{ name = $name; marketplace = $market } } else { $_ }
    } | Where-Object { $_.name -eq $Script:Plugin }) | Select-Object -First 1
}

# Every plugin copy Claude Code lists, read from inside the folder, since it reports "enabled" for the folder it runs in.
# A copy runs from a folder (Dev) when it has readFromFolder; RunsOn is the marketplace of the agentlayer it runs on,
# empty for a plugin not built on agentlayer.
function Get-PluginListing([string]$Folder) {
  if ($null -eq $Script:Listing -or $Script:ListingFor -ne $Folder) {
    $Script:ListingFor = $Folder
    Push-Location $Folder
    try {
      $raw = @((claude plugin list --json 2>$null) -join "`n" | ConvertFrom-Json)
      $copies = @($raw | ForEach-Object {
          [pscustomobject]@{
            Folder = $(if ($_.scope -eq 'user') { '*' } elseif ($_.projectPath) { Get-RealPath $_.projectPath } else { '' })
            Plugin = "$($_.id)".Split('@')[0]
            Source = "$($_.id)".Split('@')[1]
            Root = $(if ($_.readFromFolder) { $_.readFromFolder } else { $_.installPath })
            Enabled = $_.enabled -ne $false
            Scope = $(if ($_.scope) { $_.scope } else { 'local' })
            Dev = [bool]$_.readFromFolder
            RunsOn = ''
          }
        })
      foreach ($copy in $copies) {
        $copy.RunsOn = if ($copy.Plugin -eq $Script:Plugin) { $copy.Source }
          elseif ($copy.Dev) {
            $needs = Find-BaseDependency ((Read-Json (Join-Path $copy.Root '.claude-plugin' 'marketplace.json')).plugins | Where-Object { $_.name -eq $copy.Plugin } | Select-Object -First 1)
            if (-not $needs) { '' } elseif ($needs.marketplace) { $needs.marketplace } else { $copy.Source }
          }
          # The cache holds no catalog to read, so a marketplace install is matched by its neighbour: a team catalog
          # lists agentlayer beside its own plugin.
          elseif (@($copies | Where-Object { $_.Plugin -eq $Script:Plugin -and $_.Folder -eq $copy.Folder -and $_.Source -eq $copy.Source }).Count) { $copy.Source }
          else { '' }
      }
      $Script:Listing = $copies
    } catch { $Script:Listing = @() } finally { Pop-Location }
  }
  $Script:Listing
}

# The copy of a plugin (agentlayer unless named, from that marketplace when one is named) a folder uses: its own
# entry, or a user-wide one.
function Get-PluginFor([string]$Folder, [string]$Plugin = $Script:Plugin, [string]$Market = '') {
  if (-not (Test-Path $Folder)) { return $null }
  $here = (Resolve-Path $Folder).Path
  $copies = @(Get-PluginListing $here | Where-Object { $_.Plugin -eq $Plugin -and (-not $Market -or $_.Source -eq $Market) })
  $mine = $copies | Where-Object { $_.Folder -eq $here } | Select-Object -First 1
  if (-not $mine) { $mine = $copies | Where-Object { $_.Folder -eq '*' } | Select-Object -First 1 }
  $mine
}

# The plugin a home installs itself: the one built on agentlayer when it has one (turned on or not, so a team plugin
# switched off is still the one checked), else agentlayer.
function Get-TopPlugin([string]$Folder) {
  if (-not (Test-Path $Folder)) { return $Script:Plugin }
  $here = (Resolve-Path $Folder).Path
  $builtOn = Get-PluginListing $here | Where-Object { $_.Folder -eq $here -and $_.Plugin -ne $Script:Plugin -and $_.RunsOn } | Select-Object -Last 1
  if ($builtOn) { $builtOn.Plugin } else { $Script:Plugin }
}

# A plugin's checkout: any plugin, or the one named.
function Test-Clone([string]$Folder, [string]$Plugin = '') {
  $manifest = Read-Json (Join-Path $Folder '.claude-plugin' 'plugin.json')
  if (-not $manifest) { return $false }
  (-not $Plugin) -or $manifest.name -eq $Plugin
}

# What an agent's folder must hold, one record that every check and shown command reads: Plugin; Source (marketplace;
# empty: any but a dev one); Repo (to add, when Source isn't known); Clone (dev folder; empty: a marketplace); Base and
# BaseClone (where agentlayer comes from); Strict (a mismatch fails).
function New-Plan([string]$Plugin, [string]$Source = '', [string]$Repo = '', [string]$Clone = '', [string]$Base = '', [string]$BaseClone = '', [bool]$Strict = $false) {
  [pscustomobject]@{ Plugin = $Plugin; Source = $Source; Repo = $Repo; Clone = $Clone; Base = $Base; BaseClone = $BaseClone; Strict = $Strict }
}

# The plan for one agent's folder: a new agent's is the one chosen. An agent being checked is held to what it installed
# itself, from wherever it came; with nothing installed, to the path read from the agents here.
function Get-Plan([string]$Target) {
  if (-not $Script:PathFromHome) { return $Script:Chosen }
  $top = Get-TopPlugin $Target
  $copy = Get-PluginFor $Target $top
  if (-not $copy) { return $Script:Chosen }
  New-Plan $top $copy.Source '' $(if ($copy.Dev) { $copy.Root } else { '' }) $copy.RunsOn
}

# What a clone is: its plugin, its dev marketplace (Source), and where the agentlayer it runs on comes from (Base,
# empty when it isn't built on agentlayer).
function Read-Clone([string]$Folder) {
  $plugin = Get-JsonField (Join-Path $Folder '.claude-plugin' 'plugin.json') 'name'
  $market = Read-Json (Join-Path $Folder '.claude-plugin' 'marketplace.json')
  $needs = Find-BaseDependency ($market.plugins | Where-Object { $_.name -eq $plugin } | Select-Object -First 1)
  $source = [string]$market.name
  $base = if (-not $needs) { '' } elseif ($needs.marketplace) { $needs.marketplace } else { $source }
  # agentlayer's own checkout always carries its dev marketplace; a fork that dropped it still installs from one.
  if ($plugin -eq $Script:Plugin) {
    if (-not $source) { $source = $Script:DevMarketplace }
    $base = $source
  }
  [pscustomobject]@{ Plugin = $plugin; Source = $source; Base = $base }
}

# Options for a picker: Key spots duplicates, Value is what picking it gives, Agents the agents that use it.
function Add-Offer([System.Collections.ArrayList]$Offers, [string]$Key, [string]$Value, [string]$Label, [string]$Agent) {
  $same = $Offers | Where-Object { $_.Key -eq $Key } | Select-Object -First 1
  if ($same) {
    if ($Agent) { $same.Agents = @($same.Agents) + $Agent }
    return
  }
  $null = $Offers.Add([pscustomobject]@{ Key = $Key; Value = $Value; Label = $Label; Agents = @($(if ($Agent) { $Agent })) })
}

# The picked offer, or $null for the last option ("another").
function Read-Offer([string]$Question, [System.Collections.ArrayList]$Offers, [string]$Another) {
  $shown = @($Offers | Select-Object -First 8)
  $labels = @($shown | ForEach-Object { if ($_.Agents.Count) { "$($_.Label) · used by $($_.Agents -join ', ')" } else { $_.Label } }) + $Another
  $choice = Read-Choice $Question $labels
  if ($choice -le $shown.Count) { $shown[$choice - 1] } else { $null }
}

# The marketplace a new agent's plugin comes from, as a plugin with its marketplace name or a repository to add:
# AgentLayer's, one this PC's agents install from, or another.
function Read-Market([string[]]$Homes) {
  $agentlayer = [pscustomobject]@{ Plugin = $Script:Plugin; Source = ''; Repo = $Script:MarketplaceRepo }
  # Outside the guide the first option is taken unasked, so the agents' marketplaces would be read for nothing.
  if ($Script:Mode -ne 'guide') { return $agentlayer }
  $offers = [System.Collections.ArrayList]::new()
  Add-Offer $offers "$($Script:Plugin)@$($Script:MarketplaceName)" "$($Script:Plugin)@$($Script:MarketplaceName)" "$($Script:Plugin)`tthe AgentLayer marketplace" ''
  foreach ($folder in $Homes) {
    $top = Get-TopPlugin $folder
    $copy = Get-PluginFor $folder $top
    if ($copy -and $copy.Enabled -and -not $copy.Dev) {
      Add-Offer $offers "$top@$($copy.Source)" "$top@$($copy.Source)" "$top`tthe $($copy.Source) marketplace" (Split-Path $folder -Leaf)
    }
  }
  $picked = Read-Offer 'Which marketplace does the plugin come from?' $offers "Another marketplace`tyour team's, or a fork's"
  if ($picked -and $picked.Key -eq $offers[0].Key) { return $agentlayer }
  if ($picked) {
    $plugin, $source = $picked.Value.Split('@')
    return [pscustomobject]@{ Plugin = $plugin; Source = $source; Repo = '' }
  }
  while (($address = Read-Answer "What's the marketplace's GitHub repository?" '' 'owner/repo') -notmatch $Script:RepoPattern) {
    Write-Host "  `"$address`" isn't a repository: owner/repo, or an https URL." -ForegroundColor Red
  }
  while (($plugin = Read-Answer 'Which plugin should it install from there?' $Script:Plugin) -notmatch $Script:PluginPattern) {
    Write-Host "  `"$plugin`" isn't a plugin name: lowercase letters, digits and hyphens." -ForegroundColor Red
  }
  [pscustomobject]@{ Plugin = $plugin; Source = ''; Repo = $address }
}

# A clone or fork for a new agent: the usual folder when it holds one, one this PC's agents run from, or another folder,
# asked for until it holds the plugin. With a plugin named, only that plugin's clones are offered.
function Read-CloneFolder([string[]]$Homes, [string]$Want = '', [string]$For = 'It') {
  $offers = [System.Collections.ArrayList]::new()
  $question = if ($Want) { "$For runs on a clone of $Want. Where's yours?" } else { "Where's the plugin's clone or fork?" }
  $usual = $Script:DefaultClone
  if (Test-Clone $usual $Script:Plugin) { Add-Offer $offers (Get-RealPath $usual) $usual "$usual`t$($Script:Plugin)" '' }
  # A team agent runs from two clones, its own plugin's and agentlayer's, and either can start a new agent.
  foreach ($folder in $Homes) {
    $plugins = if ($Want) { @($Want) } else { @(Get-TopPlugin $folder) + $Script:Plugin | Select-Object -Unique }
    foreach ($plugin in $plugins) {
      $copy = Get-PluginFor $folder $plugin
      if ($copy -and $copy.Enabled -and $copy.Dev) { Add-Offer $offers (Get-RealPath $copy.Root) $copy.Root "$($copy.Root)`t$plugin" (Split-Path $folder -Leaf) }
    }
  }
  if ($offers.Count) {
    $picked = Read-Offer $question $offers 'Another folder'
    if ($picked) { return $picked.Value }
    $question = 'Which folder is it in?'
  } elseif ($Script:Mode -ne 'guide') {
    return $usual
  }
  while ($true) {
    $answer = Read-Answer $question '' 'its full path, or one starting with ~'
    if ($answer) {
      $folder = [IO.Path]::GetFullPath($answer -replace '^~', $HOME)
      if (Test-Clone $folder $Want) { return $folder }
      Write-Host "  There's no $(if ($Want) { $Want } else { 'plugin' }) clone or fork at $folder." -ForegroundColor Red
    }
  }
}

# Playwright writes INSTALLATION_COMPLETE last, so a browser folder without it is an interrupted download. The web
# tools launch the headless shell, which downloads separately after Chromium.
function Test-Packages([string]$Root) {
  $browsers = Join-Path $Root 'node_modules' 'playwright-core' '.local-browsers'
  $ready = { param($Filter) @(Get-ChildItem -Directory $browsers -Filter $Filter -ErrorAction SilentlyContinue | Where-Object { Test-Path (Join-Path $_.FullName 'INSTALLATION_COMPLETE') }).Count -gt 0 }
  (Test-Path (Join-Path $Root 'node_modules')) -and (& $ready 'chromium-*') -and (& $ready 'chromium_headless_shell-*')
}

function Get-FolderProblem([string]$Target) {
  if (($Target -split '[\\/]') -contains '..' -or ($Target -split '[\\/]') -contains '.') { return 'Give the folder as a plain path, without . or ..' }
  $above = $HOME
  while ($above) {
    if ([IO.Path]::GetFullPath($Target).TrimEnd('\', '/') -eq [IO.Path]::GetFullPath($above).TrimEnd('\', '/')) {
      return "$Target is your home folder, or above it. An agent needs a folder of its own."
    }
    $above = Split-Path $above -Parent
  }
  $plugin = Get-HomePlugin $Target
  if ($plugin -and $plugin -ne $Script:Plugin) {
    return "$Target is a home another plugin made. Open it with that plugin and run its move command, which copies it to a new folder for this one."
  }
  $parent = Split-Path $Target -Parent
  while ($parent) {
    if ((Test-Path (Join-Path $parent 'SOUL.md')) -or (Test-Path (Join-Path $parent '.state' 'version.json'))) {
      return "$Target is inside another agent's home ($parent). An agent's home is a folder of its own."
    }
    $parent = Split-Path $parent -Parent
  }
  if (-not $plugin -and (Test-Path (Join-Path $Target 'SOUL.md'))) { return "$Target already holds an agent this guide didn't set up (it has a SOUL.md)." }
  $probe = $Target
  while ($probe -and -not (Test-Path $probe)) { $probe = Split-Path $probe -Parent }
  if ($probe -and (git -C $probe rev-parse --is-inside-work-tree 2>$null) -eq 'true') { return "$Target is inside a git repository. An agent's home is a folder of its own." }
  return ''
}

# A pinned AGENT_HOME makes Claude Code use that home wherever it starts; a pin at this agent's own folder is fine.
function Get-PinProblem([string]$Target) {
  $pin = $env:AGENT_HOME
  $where = 'in your shell'
  $settings = Join-Path $(if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }) 'settings.json'
  if (-not $pin -and (Test-Path $settings)) {
    try { $pin = [string](Get-Content $settings -Raw | ConvertFrom-Json).env.AGENT_HOME } catch { $pin = '' }
    $where = 'in your Claude Code settings'
  }
  if (-not $pin) { return '' }
  $pin = $pin -replace '^~', $HOME
  if ((Test-Path $Target) -and (Test-Path $pin) -and (Resolve-Path $pin).Path -eq (Resolve-Path $Target).Path) { return '' }
  "AGENT_HOME is set to $pin $where, so Claude Code would use that home instead of $Target. Remove the pin, then run the guide again."
}

# A tool as a shown command names it: bare when the window the guide started in finds it, else by its full path
# with the call operator, since PATH changes in this process never reach the user's other windows.
function Format-Tool([string]$Tool) {
  $found = Get-Command $Tool -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found -and ($Script:StartPath -split ';') -notcontains (Split-Path $found.Source)) { return "& $(Format-Path $found.Source)" }
  $Tool
}

# A path as a command shows it: bare when nothing needs quoting, else in single quotes with any quote doubled.
function Format-Path([string]$Path) {
  if ($Path -match '^[\w\\/:.@+-]+$') { return $Path }
  "'" + ($Path -replace "'", "''") + "'"
}

# The folder must hold a clone or fork (of that plugin, when one is named); the guide stops there until it does.
function Invoke-CloneStep([string]$Title, [string]$Folder, [string]$Plugin = '') {
  $null = Invoke-Step $Title 'required' { $Script:Detail = $Folder; Test-Clone $Folder $Plugin } {
    Write-Para "Put your clone or fork of $(if ($Plugin) { $Plugin } else { 'the plugin' }) in $Folder, or run the guide again and pick the folder it's in."
  }
  if ($Script:Pending) { Complete-Guide }
}

# --- The plugin step ---

# For a plugin built on agentlayer, the agentlayer copy it runs on, from that marketplace (and that clone, when given).
# Sets baseRoot to that copy for this folder and baseExtra to every other one, which would load beside it. False when
# there's no marketplace to look for yet.
function Find-BaseCopies([string]$Target, [string]$Market, [string]$Clone = '') {
  $script:baseWantMarket = $Market
  if (-not $Market -or -not (Test-Path $Target)) { return $false }
  $here = (Resolve-Path $Target).Path
  foreach ($copy in @(Get-PluginListing $here | Where-Object { $_.Plugin -eq $Script:Plugin -and $_.Enabled -and ($_.Folder -eq $here -or $_.Folder -eq '*') })) {
    $rootMatches = (-not $Clone) -or (Test-SameFolder $copy.Root $Clone)
    if (-not $script:baseRoot -and $copy.Source -eq $Market -and $rootMatches) { $script:baseRoot = $copy.Root }
    else { $script:baseExtra += $copy }
  }
  $true
}

# The installed plugin comes from the plan's clone, or from a marketplace (the plan's one, when its name is known).
function Test-FromPlan($Plan) {
  if ($Plan.Clone) {
    if ($script:found.Source -eq $Plan.Source -and (Test-SameFolder $script:found.Root $Plan.Clone)) { return $true }
    $Script:Detail += ', not your clone'
    return $false
  }
  if ($script:found.Dev) { $Script:Detail += ', not the marketplace'; return $false }
  if ($Plan.Source -and $script:found.Source -ne $Plan.Source) { $Script:Detail += ", not the $($Plan.Source) one"; return $false }
  $true
}

# The install that's there, against the folder's plan.
function Test-PluginStep([string]$Target) {
  $script:planOk = $false
  $script:baseRoot = ''
  $script:baseExtra = @()
  $script:baseWantMarket = ''
  $script:plan = Get-Plan $Target
  $plan = $script:plan
  $script:found = Get-PluginFor $Target $plan.Plugin
  if (-not $script:found) {
    $Script:Detail = 'not installed for this folder'
    if ($plan.Plugin -ne $Script:Plugin) { $null = Find-BaseCopies $Target $plan.Base $plan.BaseClone }
    return $false
  }
  $Script:Detail = if ($script:found.Dev) { "dev install from $($script:found.Root)" } else { "from the $($script:found.Source) marketplace" }
  if (-not $script:found.Enabled) { $Script:Detail += ', but turned off'; return $false }
  if ($plan.Strict -and -not (Test-FromPlan $plan)) { return $false }
  $script:planOk = $true
  $runsOn = if ($script:found.RunsOn) { $script:found.RunsOn } else { $script:found.Source }
  # agentlayer runs on itself, so its own copy is the one expected and any other is a second.
  $clone = if ($plan.Plugin -eq $Script:Plugin) { $script:found.Root } else { $plan.BaseClone }
  if (-not (Find-BaseCopies $Target $runsOn $clone)) { return $true }
  if (-not $script:baseRoot) { $Script:Detail += ", but not the $($Script:Plugin) it runs on"; return $false }
  if ($script:baseExtra.Count) { $Script:Detail += ", beside a second copy of $($Script:Plugin)"; return $false }
  $true
}

# A copy this folder shouldn't load: a user-wide one is switched off for this folder only, a local one removed.
function Format-Removal([string]$Target, [string]$Plugin, [string]$Source, [string]$Scope) {
  $here = "Set-Location $(Format-Path $Target)"
  if ($Scope -eq 'user') { "$here; $(Format-Tool 'claude') plugin disable $Plugin@$Source -s local" }
  else { "$here; $(Format-Tool 'claude') plugin uninstall $Plugin@$Source -s $Scope" }
}

function Show-PluginStep([string]$Target) {
  $here = "Set-Location $(Format-Path $Target)"
  $claude = Format-Tool 'claude'
  $plan = $script:plan
  $want = $plan.Plugin
  if ($script:found -and -not $script:found.Enabled) {
    Write-Para 'The plugin is installed for this folder but turned off, which happens when the trust question is dismissed. Turn it back on:'
    Write-Box @("$here; $claude plugin enable $want@$($script:found.Source) -s local")
    return
  }
  $remove = @()
  if (-not $script:planOk -and $script:found) {
    Write-Para $(if ($script:found.Scope -eq 'user') {
        "This folder uses the plugin from $($script:found.Source) that every folder shares, not the one you picked. The first line switches that copy off for this folder only."
      } else {
        "This folder has the plugin from $($script:found.Source), not the one you picked. The first line removes that copy."
      })
    $remove += Format-Removal $Target $want $script:found.Source $script:found.Scope
  }
  if ($script:baseExtra.Count) {
    Write-Para "This folder also has a second copy of $($Script:Plugin), and both would load, each hook and tool twice. The line for each takes it out of this folder."
    $remove += @($script:baseExtra | ForEach-Object { Format-Removal $Target $Script:Plugin $_.Source $_.Scope })
  }
  $add = @()
  if ($script:planOk) {
    if (-not $script:baseRoot) {
      Write-Para "$want runs on $($Script:Plugin), from the $($script:baseWantMarket) marketplace. Switch it on for this folder:"
      $add = @("$here; $claude plugin install $($Script:Plugin)@$($script:baseWantMarket) -s local")
    }
  } elseif ($plan.Clone) {
    if ($want -eq $Script:Plugin) {
      Write-Para 'Add your clone as a marketplace, then switch the plugin on for this folder only.'
    } else {
      Write-Para "Add the clones as marketplaces, then switch $want on for this folder only; $($Script:Plugin) comes with it. If a line says a marketplace is already added, that's fine."
      if ($plan.BaseClone) { $add += "$claude plugin marketplace add $(Format-Path $plan.BaseClone)" }
      if ($plan.Base -eq $Script:MarketplaceName) { $add += "$claude plugin marketplace add $($Script:MarketplaceRepo)" }
    }
    $add += "$claude plugin marketplace add $(Format-Path $plan.Clone)"
    $add += "$here; $claude plugin install $want@$($plan.Source) -s local"
  } elseif ($plan.Source) {
    Write-Para "This switches $want on for this folder only, from the $($plan.Source) marketplace Claude Code already has."
    $add = @("$here; $claude plugin install $want@$($plan.Source) -s local")
  } elseif ($want -eq $Script:Plugin -and $plan.Repo -eq $Script:MarketplaceRepo) {
    Write-Para 'This switches the plugin on for this folder only, and adds the AgentLayer marketplace to Claude Code the first time.'
    $add = @("$here; $claude plugin install $want --marketplace $($plan.Repo) -s local")
  } else {
    $with = if ($want -ne $Script:Plugin) { ", with $($Script:Plugin), which it runs on," } else { '' }
    Write-Para "This switches $want on for this folder only$with and adds the $($plan.Repo) marketplace to Claude Code the first time. A private one needs Git access to it, as for a git clone: gh auth login then gh auth setup-git sets that up."
    $add = @("$here; $claude plugin install $want --marketplace $(Format-Path $plan.Repo) -s local")
  }
  Write-Box @($remove + $add)
}

# --- The run ---

function Invoke-Guide {
  if ($Check) { $Script:Mode = 'check' } elseif ($List) { $Script:Mode = 'list' }
  if ($Name -and $Name -notmatch $Script:NamePattern) {
    Write-Host "  `"$Name`" won't work as a name. Use letters, digits, spaces and hyphens, starting with a letter or digit." -ForegroundColor Red
    exit 2
  }
  if ($Repo -and $Repo -notmatch $Script:RepoPattern) {
    Write-Host "  `"$Repo`" isn't a marketplace: give its GitHub repository as owner/repo, or an https URL." -ForegroundColor Red
    exit 2
  }
  if ($Team -and $Team -notmatch $Script:PluginPattern) {
    Write-Host "  `"$Team`" isn't a plugin name: lowercase letters, digits and hyphens." -ForegroundColor Red
    exit 2
  }
  if ($Team -and -not $Dev -and -not $Repo) {
    Write-Host "  A team's plugin comes from the team's marketplace: add -Repo <owner/repo>, or -Dev with its clone." -ForegroundColor Red
    exit 2
  }
  $sourceGiven = $false
  if ($Dev) { $Script:PathChoice = 'dev'; $Script:CloneFolder = $Clone }
  elseif ($Marketplace -or $Repo) { $Script:PathChoice = 'marketplace'; $sourceGiven = $true }

  if ($Prereqs) { $Script:Goal = 'prereqs' }
  $homes = @(Find-Homes)
  if ($Script:Mode -eq 'guide') {
    Write-Banner 'Windows setup guide'
    Write-Panel 'A guide, not an installer' @(
      "Nothing here installs or changes anything by itself. It checks this PC one step at a time and shows what to do: a link to the maker's own site, or a command for you to read, copy and run yourself. Nothing needs to run as administrator.",
      'Run it again any time. Finished steps are simply ticked.'
    )
    if (-not $Script:Goal -and -not $Name -and -not $HomeFolder) {
      $Script:Goal = Read-Menu $homes
      if ($Script:Goal -eq 'check') { $Script:Mode = 'check'; $Script:Goal = 'agent' }
      if ($Script:Goal -eq 'new') { $Script:NewAgent = $true; $Script:Goal = 'agent' }
    }
  } else {
    Write-Host ''
    Write-Host "  $($Script:Bold)AgentLayer · Windows setup guide$($Script:Reset)"
  }
  if (-not $Script:Goal) { $Script:Goal = 'agent' }
  Write-Host ''

  $null = Invoke-Step 'This system' 'required' { $Script:Detail = 'Windows'; Test-Windows } {
    Write-Para 'This guide is for Windows. Elsewhere, run the curl line from the docs.'
    Write-Link $Script:Docs
  }
  if ($Script:Pending) { Complete-Guide }

  # Checking the agents here reads each one's path from its install; a new agent is always asked.
  if (-not $Script:PathChoice -and -not $Name -and -not $HomeFolder -and -not $Script:NewAgent) {
    foreach ($folder in $homes) {
      $found = Get-PluginFor $folder
      if ($found) {
        $Script:PathChoice = if ($found.Dev) { 'dev' } else { 'marketplace' }
        $Script:PathFromHome = $true
        if ($Script:PathChoice -eq 'dev' -and -not $Script:CloneFolder) { $Script:CloneFolder = $found.Root }
        break
      }
    }
  }
  if (-not $Script:PathChoice) {
    $choice = Read-Choice 'How will you use AgentLayer?' @(
      "Use the agent`tthe plugin from a marketplace (recommended)",
      "Develop the plugin`ta clone or fork of agentlayer, or of a plugin built on it")
    $Script:PathChoice = if ($choice -eq 2) { 'dev' } else { 'marketplace' }
  }
  $dev = $Script:PathChoice -eq 'dev'
  if (-not $Script:PathFromHome) { Write-Done 'Path' $(if ($dev) { 'develop the plugin' } else { 'use the agent' }) }

  $null = Invoke-Step 'Git for Windows' 'required' { Test-Tool 'git' } {
    Write-Para 'git versions what the agent knows, and Git Bash comes with it. Install it from its site, or run this:'
    Write-Box @('winget install --id Git.Git -e --source winget')
    Write-Link 'https://git-scm.com/downloads/win'
  }
  $null = Invoke-Step 'Node.js' 'required' { Test-Node } {
    if (Get-Command 'fnm' -ErrorAction SilentlyContinue) {
      Write-Para "fnm is installed. Install Node's long-term support release with it:"
      Write-Box @("$(Format-Tool 'fnm') install --lts")
    }
    else {
      Write-Para 'Node.js runs the tools and MCP servers that start with npx, which many packs and plugins use. fnm installs it and switches versions: follow the Windows install on its page, then open a new window.'
      Write-Link 'https://github.com/Schniz/fnm'
    }
  }
  $null = Invoke-Step 'Bun' 'required' { Test-Tool 'bun' $Script:MinBun } {
    if ($Script:Detail -like '* is older than *') { Write-Para "The plugin needs Bun $($Script:MinBun) or later."; Write-Box @("$(Format-Tool 'bun') upgrade") }
    else { Write-Para "Bun runs the agent's tools. Copy the Windows install line on its home page and run it."; Write-Link 'https://bun.sh' }
  }
  $null = Invoke-Step 'Claude Code' 'required' { Test-Tool 'claude' $Script:MinClaude } {
    if ($Script:Detail -like '* is older than *') { Write-Para "The plugin needs Claude Code $($Script:MinClaude) or later."; Write-Box @("$(Format-Tool 'claude') update") }
    else { Write-Para 'Claude Code is where the agent runs. Follow the Windows install on its setup page.'; Write-Link 'https://code.claude.com/docs/en/setup' }
  }
  $null = Invoke-Step 'poppler' 'recommended' { Test-Tool 'pdftoppm' } {
    Write-Para 'poppler lets the agent read PDFs.'
    Write-Box @('winget install --id oschwartz10612.Poppler -e')
  }
  $null = Invoke-Step 'jq' 'recommended' { Test-Tool 'jq' } {
    Write-Para 'jq reads JSON on the command line, and agents reach for it often.'
    Write-Box @('winget install --id jqlang.jq -e')
  }
  $null = Invoke-Step 'uv' 'recommended' { Test-Tool 'uv' } {
    Write-Para "uv runs the agent's Python scripts in a throwaway environment each time. Follow the Windows install on its page."
    Write-Link 'https://docs.astral.sh/uv/getting-started/installation/'
  }
  $null = Invoke-Step 'gh' $(if ($dev) { 'recommended' } else { 'optional' }) { Test-Tool 'gh' } {
    Write-Para $(if ($dev) { "GitHub's command line. The agent's GitHub tools run through it: reviewing a pull request, replying to its comments, and the GitHub sweep. Skip it and those stop working." } else { "GitHub's command line. Only the GitHub pack needs it." })
    Write-Box @('winget install --id GitHub.cli -e')
  }
  $programs = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs'
  $null = Invoke-Step 'Obsidian' 'recommended' { Test-App (Join-Path $programs 'Obsidian' 'Obsidian.exe') } {
    Write-Para "Obsidian reads the agent's brain: open its folder as a vault to follow the links and see the graph."
    Write-Link 'https://obsidian.md'
  }
  $null = Invoke-Step 'Tabby' $(if ($dev) { 'recommended' } else { 'optional' }) { Test-App (Join-Path $programs 'Tabby' 'Tabby.exe') } {
    Write-Para 'A terminal with a tab or split per agent session, with Git Bash as its shell.'
    Write-Link 'https://tabby.sh'
  }
  if ($dev) {
    $null = Invoke-Step 'VS Code' 'recommended' { Test-Tool 'code' } {
      Write-Para "An editor for the plugin's code while you develop it."
      Write-Link 'https://code.visualstudio.com'
    }
  }
  if ($Script:Pending) { Complete-Guide }

  Write-Host ''
  Write-Para "Windows has no sandbox for the agent's shell commands, so it asks before running them. WSL2 is the alternative: in it, the curl line from the docs sets up a Linux agent."
  if ($Script:Goal -eq 'prereqs') { Complete-Prereqs }

  # Where the plugin comes from is the machine's, so it's settled once, before the agent is named: picked or flagged
  # for a new agent, or for agents being checked the path read from the first one. A path read from a home means the
  # agents here are being checked, so a passing clone stays off the list.
  $strict = -not $Script:PathFromHome
  if ($Script:PathFromHome) { $Script:Quiet = $true }
  if ($dev) {
    if (-not $Script:CloneFolder) { $Script:CloneFolder = Read-CloneFolder $homes }
    Invoke-CloneStep 'Your clone' $Script:CloneFolder
    $clone = Read-Clone $Script:CloneFolder
    $baseClone = ''
    if ($strict) {
      if ($Team -and $clone.Plugin -ne $Team) { Write-Host "  $($Script:CloneFolder) is a clone of $($clone.Plugin), not $Team." -ForegroundColor Red; exit 1 }
      if (-not $clone.Base) {
        Write-Host "  $($Script:CloneFolder) holds $($clone.Plugin), which isn't built on $($Script:Plugin): its dev marketplace doesn't list $($Script:Plugin) as a dependency." -ForegroundColor Red
        exit 1
      }
      if ($clone.Plugin -ne $Script:Plugin -and $clone.Base -eq $Script:DevMarketplace) {
        $baseClone = Read-CloneFolder $homes $Script:Plugin $clone.Plugin
        Invoke-CloneStep "Your $($Script:Plugin) clone" $baseClone $Script:Plugin
      }
    }
    $Script:Chosen = New-Plan $clone.Plugin $clone.Source '' $Script:CloneFolder $clone.Base $baseClone $strict
  } else {
    $source = if ($Script:PathFromHome -or $sourceGiven) {
      [pscustomobject]@{ Plugin = $(if ($Team) { $Team } else { $Script:Plugin }); Source = ''; Repo = $(if ($Repo) { $Repo } else { $Script:MarketplaceRepo }) }
    } else { Read-Market $homes }
    $Script:Chosen = New-Plan $source.Plugin $source.Source $source.Repo '' $source.Source '' $strict
  }

  $newHome = ''
  if ($Name -or $HomeFolder -or $Script:NewAgent -or $homes.Count -eq 0) {
    if ($HomeFolder) { $newHome = [IO.Path]::GetFullPath($HomeFolder) }
    else {
      if (-not $Name) {
        $default = if ((Get-HomePlugin (Join-Path $Script:AgentsDir $Script:DefaultName)) -eq $Script:Plugin) { '' } else { $Script:DefaultName }
        $question = if ($homes.Count) { 'What should your new agent be called?' } else { 'What should your agent be called?' }
        while ($true) {
          $Name = Read-Answer $question $default
          if (-not $Name) { continue }
          if ($Name -notmatch $Script:NamePattern) { Write-Host "  `"$Name`" won't work: use letters, digits, spaces and hyphens." -ForegroundColor Red }
          elseif ((Get-HomePlugin (Join-Path $Script:AgentsDir $Name)) -eq $Script:Plugin) { Write-Host "  $Name is already an agent: pick another name." -ForegroundColor Red }
          else { break }
        }
      }
      $newHome = Join-Path $Script:AgentsDir $Name
    }
    if (-not $Name) { $Name = Split-Path $newHome -Leaf }
    if ($Name -notmatch $Script:NamePattern) { $Name = '' }
    if ((Get-HomePlugin $newHome) -eq $Script:Plugin) { $homes = @($newHome); $newHome = '' }
    else {
      $problem = Get-FolderProblem $newHome
      if ($problem) { Write-Host "  $problem" -ForegroundColor Red; exit 1 }
      # A folder holding only .claude, from a run that stopped after the plugin step, counts as empty.
      $files = @(Get-ChildItem -Force $newHome -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne '.claude' })
      if ($files.Count -and (Read-Choice "$newHome already holds files. Set the agent up there anyway?" @("No`tpick another folder", 'Yes, set it up there')) -ne 2) {
        Write-Para 'Pick another folder with -Name or -HomeFolder, then run the guide again.'
        exit 0
      }
    }
  }

  if ($newHome) {
    Write-Host ''
    Write-Host "  $($Script:Bold)New agent: $(Split-Path $newHome -Leaf)$($Script:Reset)"
    Write-Host ''
  } else {
    $Script:Quiet = $true
    $Script:ShowAgents = $homes
  }

  $targets = if ($newHome) { @($newHome) } else { $homes }
  foreach ($target in $targets) {
    $problem = Get-PinProblem $target
    if ($problem) { Write-Host "  $problem" -ForegroundColor Red; exit 1 }
  }
  if ($newHome) {
    $null = Invoke-Step "$(Split-Path $newHome -Leaf)'s folder" 'required' { $Script:Detail = $newHome; Test-Path $newHome } {
      Write-Para "The agent's home, where everything it knows is kept as plain files."
      Write-Box @("New-Item -ItemType Directory -Force $(Format-Path $newHome)")
    }
    if ($Script:Pending) { Complete-Guide }
  }
  $roots = @()
  foreach ($target in $targets) {
    $plugged = Invoke-Step "Plugin for $(Split-Path $target -Leaf)" 'required' { Test-PluginStep $target } { Show-PluginStep $target }
    if ($plugged) {
      $root = if ($script:baseRoot) { $script:baseRoot } else { $script:found.Root }
      if ($roots -notcontains $root) {
        $roots += $root
        $null = Invoke-Step 'Packages' 'required' { Test-Packages $root } {
          Write-Para "The plugin's packages, and the browser its web tools use: about 300 MB the first time."
          Write-Box @("Set-Location $(Format-Path $root); $(Format-Tool 'bun') install")
        }
      }
      $teamRoot = $script:found.Root
      $teamPlugin = $script:plan.Plugin
      if ($teamPlugin -ne $Script:Plugin -and $script:baseRoot -and (Test-Path (Join-Path $teamRoot 'package.json'))) {
        $null = Invoke-Step "Packages for $teamPlugin" 'required' { Test-Path (Join-Path $teamRoot 'node_modules') } {
          Write-Para "$teamPlugin's own packages."
          Write-Box @("Set-Location $(Format-Path $teamRoot); $(Format-Tool 'bun') install")
        }
      }
    }
  }
  $Script:Quiet = $false
  Complete-Guide -NewHome $newHome -Homes $targets
}

function Complete-Prereqs {
  Write-Host ''
  if ($Script:Pending -gt 0) {
    Write-Para "$($Script:Pending) required step(s) left. Run the same line again when they're done; finished steps are skipped."
    Write-Host ''
    exit 1
  }
  Write-Para 'Your PC is ready for an agent.'
  Write-Para "To set one up, run the guide again and choose Set up an agent. An agent from another plugin moves over with that plugin's own move command instead."
  Write-Host ''
  exit 0
}

function Get-JsonField([string]$File, [string]$Field) {
  [string](Read-Json $File).$Field
}

function Get-Launcher([string]$Folder) {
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
          $notes += "$name's home is set up for $behind and its plugin is $($version): start $name and run /$($Script:Plugin):upgrade."
        }
        $label = if ($version) { $version } else { 'installed' }
        if ($found.Dev) { "$label (dev)" } else { $label }
      }
    $billing = if (Test-Path (Join-Path $folder '.state' 'secrets' '.env.claude.json')) { 'token' } else { 'login' }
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
  $claude = Format-Tool 'claude'
  if ($NewHome) {
    $init = if ($Name) { "/$($Script:Plugin):init name=$Name" } else { "/$($Script:Plugin):init" }
    Write-Para 'Ready. Start setup, which asks a few questions and wakes your agent:'
    Write-Box @("Set-Location $(Format-Path $NewHome); $claude '$init'")
  } else {
    Write-Para "All set. To start an agent, run its Start command in its folder. For $(Split-Path $Homes[0] -Leaf):"
    Write-Box @("Set-Location $(Format-Path $Homes[0]); $(Get-Launcher $Homes[0])")
    Write-Para 'A new agent: run the guide again and choose Set up a new agent.'
  }
  Write-Host ''
  exit 0
}

if ($MyInvocation.InvocationName -ne '.') { Invoke-Guide }
# agentlayer:end
