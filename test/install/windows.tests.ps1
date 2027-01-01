# The Windows guide's stand-in tests. They need PowerShell 7, so they run in a container:
#   docker run --rm -v "<repo>:/src:ro" mcr.microsoft.com/dotnet/sdk:10.0 pwsh -NoProfile -File /src/test/install/windows.tests.ps1
# Each scenario runs the guide in a child pwsh that dot-sources it and replaces the tools it calls with
# functions that log every call, so nothing real is reached and every call can be checked.
$ErrorActionPreference = 'Stop'
# Linux names no Documents folder until there is one; Windows always has it.
if (-not [Environment]::GetFolderPath('MyDocuments')) { New-Item -ItemType Directory -Force (Join-Path $HOME 'Documents') | Out-Null }
$pwsh = (Get-Command pwsh -CommandType Application | Select-Object -First 1).Source
$guide = Join-Path $PSScriptRoot '..' '..' 'install' 'windows.ps1'
$failures = [System.Collections.Generic.List[string]]::new()
$passed = 0

function New-Machine {
  $base = Join-Path ([IO.Path]::GetTempPath()) "windows-guide-$([guid]::NewGuid().ToString('N'))"
  $agents = Join-Path $base 'Agents'
  New-Item -ItemType Directory -Force -Path $agents | Out-Null
  [pscustomobject]@{ Base = $base; Agents = $agents; Log = (Join-Path $base 'calls.log'); Plugins = (Join-Path $base 'plugins.json') }
}

function New-Home($Machine, [string]$Name, [string]$Plugin = 'agentlayer') {
  $folder = Join-Path $Machine.Agents $Name
  New-Item -ItemType Directory -Force -Path (Join-Path $folder '.state') | Out-Null
  @{ plugin = $Plugin } | ConvertTo-Json | Set-Content (Join-Path $folder '.state' 'version.json')
  $folder
}

function New-PluginFolder($Machine, [string]$Name, [switch]$Clone, [switch]$Packages, [string]$Plugin = 'agentlayer', [string]$Version = '', $Marketplace = $null) {
  $root = Join-Path $Machine.Base $Name
  New-Item -ItemType Directory -Force -Path $root | Out-Null
  if ($Clone -or $Version -or $Marketplace) {
    New-Item -ItemType Directory -Force -Path (Join-Path $root '.claude-plugin') | Out-Null
    $manifest = @{ name = $Plugin }
    if ($Version) { $manifest.version = $Version }
    $manifest | ConvertTo-Json | Set-Content (Join-Path $root '.claude-plugin' 'plugin.json')
  }
  if ($Marketplace) { $Marketplace | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $root '.claude-plugin' 'marketplace.json') }
  if ($Packages) {
    foreach ($name in @('chromium-1223', 'chromium_headless_shell-1223')) {
      $browser = Join-Path $root 'node_modules' 'playwright-core' '.local-browsers' $name
      New-Item -ItemType Directory -Force -Path $browser | Out-Null
      '' | Set-Content (Join-Path $browser 'INSTALLATION_COMPLETE')
    }
  }
  $root
}

# Runs the guide with stand-in tools: $Tools maps a tool to its version ('' leaves it out).
function Invoke-Scenario($Machine, [hashtable]$Tools, [string]$Params = '', [string]$Keys = '', [bool]$Windows = $true, [string]$GuideArgs = '') {
  $stubs = foreach ($tool in $Tools.Keys) {
    if ($Tools[$tool]) {
      @"
function $tool {
  Add-Content '$($Machine.Log)' ("$tool " + (`$args -join ' '))
  if (`$args[0] -eq '--version') { '$tool $($Tools[$tool])' }
  elseif ('$tool' -eq 'claude' -and `$args[0] -eq 'plugin' -and `$args[1] -eq 'list') { Get-Content '$($Machine.Plugins)' -Raw }
}
"@
    }
  }
  # The plugin's footprint, from files a scenario writes: the list as text, the whole footprint, and one agent's.
  $footprint = @'
function bun {
  Add-Content 'LOG' ("bun " + ($args -join ' '))
  # A function sets no exit code, and the guide reads the real bun's.
  $global:LASTEXITCODE = 0
  if ($args[0] -eq '--version') { 'bun 1.4.4'; return }
  if ($args -notcontains 'footprint') { return }
  if ($args -notcontains '--json') { Get-Content (Join-Path 'BASE' 'footprint.txt') -Raw; return }
  $one = @($args | Where-Object { $_ -like '--home=*' }).Count
  $data = Get-Content (Join-Path 'BASE' $(if ($one) { 'footprint-home.json' } else { 'footprint.json' })) -Raw | ConvertFrom-Json
  $id = @($args | Where-Object { $_ -like '--id=*' } | ForEach-Object { $_.Substring(5) })
  if ($id.Count) { $data.items = @($data.items | Where-Object { $_.id -eq $id[0] }) }
  $data | ConvertTo-Json -Depth 8
}
'@
  $footprintStub = if ($Tools.bun -and (Test-Path (Join-Path $Machine.Base 'footprint.txt'))) {
    $footprint.Replace('LOG', $Machine.Log).Replace('BASE', $Machine.Base)
  } else { '' }
  $script = @"
. '$guide' $GuideArgs
`$Script:AgentsDir = '$($Machine.Agents)'
function Test-Windows { `$$Windows }
function Get-RegistryPath { '' }
function Start-Process { Add-Content '$($Machine.Log)' ("open " + (`$args -join ' ')) }
function Set-Clipboard { Add-Content '$($Machine.Log)' 'copy' }
$($stubs -join "`n")
$footprintStub
$Params
Invoke-Guide
"@
  if (-not (Test-Path $Machine.Plugins)) { '[]' | Set-Content $Machine.Plugins }
  $path = $env:PATH
  # Only the stand-ins are there to find, whatever this machine has.
  $env:PATH = (New-Item -ItemType Directory -Force (Join-Path $Machine.Base 'no-tools')).FullName
  try { $output = $Keys | & $pwsh -NoProfile -Command $script 2>&1 | Out-String } finally { $env:PATH = $path }
  [pscustomobject]@{ Code = $LASTEXITCODE; Out = $output; Calls = @(if (Test-Path $Machine.Log) { Get-Content $Machine.Log }) }
}

# Each entry: Home, Root, Source, and optionally Plugin (agentlayer), Scope (local), Enabled ($true), and Dev (a source
# ending in -dev), which lists the copy as read from its folder.
function Set-Plugins($Machine, [object[]]$Entries) {
  ConvertTo-Json -InputObject @($Entries | ForEach-Object {
      $entry = @{
        id = "$(if ($_.Plugin) { $_.Plugin } else { 'agentlayer' })@$($_.Source)"
        scope = $(if ($_.Scope) { $_.Scope } else { 'local' })
        projectPath = $_.Home
        installPath = $_.Root
        enabled = $(if ($null -eq $_.Enabled) { $true } else { $_.Enabled })
      }
      if ($(if ($null -eq $_.Dev) { $_.Source -like '*-dev' } else { $_.Dev })) { $entry.readFromFolder = $_.Root }
      $entry
    }) | Set-Content $Machine.Plugins
}

# A clone of the team plugin acme, whose dev marketplace takes agentlayer from $Dependencies.
function New-AcmeClone($Machine, [object[]]$Dependencies = @(@{ name = 'agentlayer'; marketplace = 'agentlayer-dev' })) {
  New-PluginFolder $Machine 'acme-agent' -Plugin 'acme' -Marketplace @{ name = 'acme-dev'; plugins = @(@{ name = 'acme'; dependencies = $Dependencies }) }
}

$readOnly = @('^\S+ --version$', '^claude plugin list --json$', '^git -C \S+ rev-parse --is-inside-work-tree$', '^open https?://\S+$', '^copy$', '^bun \S+ footprint( --\S+)*$')
function Get-ChangingCalls($Run) { @($Run.Calls | Where-Object { $call = $_; -not ($readOnly | Where-Object { $call -match $_ }) }) }

function Test-Case([string]$Name, [scriptblock]$Body) {
  try {
    & $Body
    $script:passed++
    Write-Host "  pass  $Name"
  } catch {
    $failures.Add("$Name`n      $($_.Exception.Message)")
    Write-Host "  FAIL  $Name" -ForegroundColor Red
  }
}

function Assert-Contains([string]$Text, [string]$Part) { if (-not $Text.Contains($Part)) { throw "expected the output to contain: $Part`n$Text" } }
function Assert-NotContains([string]$Text, [string]$Part) { if ($Text.Contains($Part)) { throw "expected the output not to contain: $Part" } }
function Assert-Match([string]$Text, [string]$Pattern) { if ($Text -notmatch $Pattern) { throw "expected the output to match: $Pattern`n$Text" } }
function Assert-Equal($Actual, $Expected) { if ($Actual -ne $Expected) { throw "expected $Expected, got $Actual" } }

$all = @{ git = '2.47.1'; node = '24.11.1'; bun = '1.4.4'; claude = '2.1.357'; pdftoppm = '24.08.0'; jq = '1.7.1'; uv = '0.12.0'; gh = '2.60.0'; ffmpeg = '7.1'; code = '1.95.0' }

function New-SetUpMachine {
  $machine = New-Machine
  $cache = New-PluginFolder $machine 'cache' -Packages
  $oppi = New-Home $machine 'Oppi'
  Set-Plugins $machine @(@{ Home = $oppi; Root = $cache; Source = 'agentlayer' })
  $programs = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs'
  foreach ($app in @('Tabby/Tabby.exe')) {
    $path = Join-Path $programs $app
    New-Item -ItemType Directory -Force -Path (Split-Path $path) | Out-Null
    if (-not (Test-Path $path)) { '' | Set-Content $path }
  }
  $machine
}

Test-Case 'a set-up machine is all ticks, asks nothing and changes nothing' {
  $machine = New-SetUpMachine
  $run = Invoke-Scenario $machine $all
  Assert-Equal $run.Code 0
  Assert-NotContains $run.Out 'Path ·'
  Assert-NotContains $run.Out 'Plugin for Oppi'
  Assert-Contains $run.Out 'Your agents'
  Assert-Match $run.Out '\| Oppi +\| \S+ +\| installed +\| login +\| claude +\|'
  Assert-Contains $run.Out 'All set.'
  Assert-NotContains $run.Out '[Enter] check'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'a bare machine lists every step with its link or command' {
  $machine = New-Machine
  $run = Invoke-Scenario $machine @{} '$List = $true'
  Assert-Equal $run.Code 1
  Assert-Contains $run.Out 'winget install --id Git.Git -e --source winget'
  Assert-Contains $run.Out 'https://github.com/Schniz/fnm'
  Assert-Contains $run.Out 'https://bun.sh'
  Assert-Contains $run.Out 'https://code.claude.com/docs/en/setup'
  Assert-Contains $run.Out 'required step(s) left'
}

Test-Case 'a Claude Code below the floor shows both versions and the update command' {
  $machine = New-SetUpMachine
  $tools = $all.Clone()
  $tools.claude = '2.1.300'
  $run = Invoke-Scenario $machine $tools '$List = $true'
  Assert-Contains $run.Out '2.1.300 is older than 2.1.354'
  Assert-Contains $run.Out 'claude update'
}

Test-Case 'the guide waits on a required step and quits cleanly' {
  $machine = New-Machine
  $run = Invoke-Scenario $machine @{} '' '1'
  Assert-Equal $run.Code 0
  Assert-Contains $run.Out 'Stopped here.'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'on the dev path the clone is checked and the plugin comes from its own marketplace' {
  $machine = New-SetUpMachine
  $clone = New-PluginFolder $machine 'clone' -Clone
  New-Item -ItemType Directory -Force -Path (Join-Path $machine.Agents 'Ada') | Out-Null
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada'; `$Dev = `$true; `$Clone = '$clone'; `$List = `$true"
  Assert-Contains $run.Out 'Your clone'
  Assert-Contains $run.Out "claude plugin marketplace add $clone"
  Assert-Contains $run.Out 'claude plugin install agentlayer@agentlayer-dev -s local'
}

Test-Case '-Dev -Clone passed as parameters keeps the clone folder' {
  $machine = New-SetUpMachine
  $clone = New-PluginFolder $machine 'my clone' -Clone
  New-Item -ItemType Directory -Force -Path (Join-Path $machine.Agents 'Ada') | Out-Null
  $run = Invoke-Scenario $machine $all '$List = $true' '' $true "-Name Ada -Dev -Clone '$clone'"
  Assert-Contains $run.Out "claude plugin marketplace add '$clone'"
}

Test-Case '-Packs keeps the requested tools and rejects unknown names' {
  $machine = New-SetUpMachine
  $run = Invoke-Scenario $machine $all -GuideArgs "-Prereqs -List -Marketplace -Packs 'media,search'"
  Assert-Contains $run.Out 'ffmpeg'
  Assert-Contains $run.Out 'Perplexity account'
  Assert-NotContains $run.Out 'Analyze YouTube links'
  $invalid = Invoke-Scenario $machine $all -GuideArgs '-Prereqs -List -Marketplace -Packs bad'
  Assert-Equal $invalid.Code 2
  Assert-Contains $invalid.Out "isn't a pack list"
}

Test-Case 'a ready new folder ends with setup''s command, with the name passed on' {
  $machine = New-SetUpMachine
  $ada = Join-Path $machine.Agents 'Ada'
  New-Item -ItemType Directory -Force -Path $ada | Out-Null
  $cache = New-PluginFolder $machine 'cache2' -Packages
  Set-Plugins $machine @(@{ Home = $ada; Root = $cache; Source = 'agentlayer' })
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada'; `$Marketplace = `$true"
  Assert-Equal $run.Code 0
  Assert-Contains $run.Out "claude '/agentlayer:init name=Ada packs=media'"
}

Test-Case 'a home another plugin made is pointed at its move' {
  $machine = New-SetUpMachine
  $other = New-Home $machine 'Other' 'acme-agent'
  $run = Invoke-Scenario $machine $all "`$HomeFolder = '$other'; `$Marketplace = `$true; `$List = `$true"
  Assert-Equal $run.Code 1
  Assert-Contains $run.Out 'move command'
}

Test-Case 'a name that breaks the rule is refused' {
  $machine = New-Machine
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada;x'"
  Assert-Equal $run.Code 2
  Assert-Contains $run.Out "won't work as a name"
}

function New-AdaFolder($Machine) {
  $ada = Join-Path $Machine.Agents 'Ada'
  New-Item -ItemType Directory -Force -Path $ada | Out-Null
  $ada
}

Test-Case 'a team clone that takes agentlayer from a clone: both clones, two marketplaces, one install' {
  $machine = New-SetUpMachine
  $acme = New-AcmeClone $machine
  $base = New-PluginFolder $machine 'agentlayer-agent' -Clone
  $null = New-AdaFolder $machine
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada'; `$Dev = `$true; `$Clone = '$acme'; `$List = `$true; `$Script:DefaultClone = '$base'"
  Assert-Contains $run.Out 'Your agentlayer clone'
  Assert-Contains $run.Out "claude plugin marketplace add $base"
  Assert-Contains $run.Out "claude plugin marketplace add $acme"
  Assert-Contains $run.Out 'claude plugin install acme@acme-dev -s local'
  if ($run.Out.IndexOf("add $base") -gt $run.Out.IndexOf("add $acme")) { throw "agentlayer's clone should be added first" }
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'a team clone whose dev marketplace lists agentlayer itself needs one marketplace' {
  $machine = New-SetUpMachine
  $acme = New-PluginFolder $machine 'acme-agent' -Plugin 'acme' -Marketplace @{ name = 'acme-dev'; plugins = @(@{ name = 'acme'; dependencies = @('agentlayer') }, @{ name = 'agentlayer' }) }
  $null = New-AdaFolder $machine
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada'; `$Dev = `$true; `$Clone = '$acme'; `$List = `$true"
  Assert-NotContains $run.Out 'agentlayer clone'
  Assert-Equal ([regex]::Matches($run.Out, 'plugin marketplace add').Count) 1
  Assert-Contains $run.Out 'claude plugin install acme@acme-dev -s local'
}

Test-Case 'a clone of a plugin not built on agentlayer is refused' {
  $machine = New-SetUpMachine
  $acme = New-AcmeClone $machine @()
  $null = New-AdaFolder $machine
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada'; `$Dev = `$true; `$Clone = '$acme'; `$List = `$true"
  Assert-Equal $run.Code 1
  Assert-Contains $run.Out "isn't built on agentlayer"
}

Test-Case 'a clone of another plugin than -Team names is refused' {
  $machine = New-SetUpMachine
  $acme = New-AcmeClone $machine
  $null = New-AdaFolder $machine
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada'; `$Dev = `$true; `$Clone = '$acme'; `$Team = 'umbrella'; `$List = `$true"
  Assert-Equal $run.Code 1
  Assert-Contains $run.Out 'is a clone of acme, not umbrella'
}

Test-Case 'a team plugin from its marketplace, nothing installed yet: one line, which brings agentlayer' {
  $machine = New-SetUpMachine
  $null = New-AdaFolder $machine
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada'; `$Team = 'acme'; `$Repo = 'acme/acme-agent-marketplace'; `$List = `$true"
  Assert-Contains $run.Out 'claude plugin install acme --marketplace acme/acme-agent-marketplace -s local'
  Assert-Match $run.Out 'with agentlayer, which it\s+runs on'
  Assert-NotContains $run.Out 'Which marketplace'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'a team plugin installed with its agentlayer is ticked, and the table names both' {
  $machine = New-SetUpMachine
  $cache = New-PluginFolder $machine 'base-cache' -Packages
  $acmeCache = New-PluginFolder $machine 'acme-cache' -Plugin 'acme' -Version '2.0.0'
  $nova = New-Home $machine 'Nova'
  Set-Plugins $machine @(
    @{ Home = (Join-Path $machine.Agents 'Oppi'); Root = $cache; Source = 'agentlayer' },
    @{ Home = $nova; Root = $cache; Source = 'acme' },
    @{ Home = $nova; Root = $acmeCache; Source = 'acme'; Plugin = 'acme' })
  $ticked = Invoke-Scenario $machine $all "`$Name = 'Nova'; `$Team = 'acme'; `$Repo = 'acme/acme-agent-marketplace'; `$List = `$true"
  Assert-Equal $ticked.Code 0
  $checked = Invoke-Scenario $machine $all '' "`n"
  Assert-Match $checked.Out '\| Nova +\| \S+ +\| acme 2\.0\.0 \+ agentlayer installed +\|'
}

Test-Case 'a second agentlayer beside a team plugin is removed, and the team''s kept' {
  $machine = New-SetUpMachine
  $cache = New-PluginFolder $machine 'base-cache' -Packages
  $ours = New-PluginFolder $machine 'ours' -Packages
  $acmeCache = New-PluginFolder $machine 'acme-cache'
  $ada = New-AdaFolder $machine
  Set-Plugins $machine @(
    @{ Home = $ada; Root = $ours; Source = 'agentlayer' },
    @{ Home = $ada; Root = $cache; Source = 'acme' },
    @{ Home = $ada; Root = $acmeCache; Source = 'acme'; Plugin = 'acme' })
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada'; `$Team = 'acme'; `$Repo = 'acme/acme-agent-marketplace'; `$List = `$true"
  Assert-Contains $run.Out 'beside a second copy of agentlayer'
  Assert-Contains $run.Out 'claude plugin uninstall agentlayer@agentlayer -s local'
  Assert-NotContains $run.Out 'plugin uninstall agentlayer@acme'
  Assert-NotContains $run.Out 'plugin install acme'
}

Test-Case 'a team agent whose own plugin is turned off gets the line to turn it back on' {
  $machine = New-SetUpMachine
  $cache = New-PluginFolder $machine 'base-cache' -Packages
  $acmeCache = New-PluginFolder $machine 'acme-cache'
  $nova = New-Home $machine 'Nova'
  Set-Plugins $machine @(
    @{ Home = (Join-Path $machine.Agents 'Oppi'); Root = $cache; Source = 'agentlayer' },
    @{ Home = $nova; Root = $cache; Source = 'acme' },
    @{ Home = $nova; Root = $acmeCache; Source = 'acme'; Plugin = 'acme'; Enabled = $false })
  $run = Invoke-Scenario $machine $all '$List = $true'
  Assert-Equal $run.Code 1
  Assert-Contains $run.Out 'claude plugin enable acme@acme -s local'
  Assert-Match $run.Out '\| Nova +\| \S+ +\| acme turned off \+ agentlayer installed +\|'
}

Test-Case 'the table reads the agentlayer a team plugin runs on, not the first one listed' {
  $machine = New-SetUpMachine
  $stale = New-PluginFolder $machine 'stale' -Packages -Version '1.0.0'
  $base = New-PluginFolder $machine 'base' -Packages -Version '2.0.0'
  $acmeCache = New-PluginFolder $machine 'acme-cache' -Plugin 'acme' -Version '3.0.0'
  $nova = New-Home $machine 'Nova'
  Set-Plugins $machine @(
    @{ Home = (Join-Path $machine.Agents 'Oppi'); Root = $base; Source = 'agentlayer' },
    @{ Home = $nova; Root = $stale; Source = 'obsolete'; Enabled = $false },
    @{ Home = $nova; Root = $base; Source = 'acme' },
    @{ Home = $nova; Root = $acmeCache; Source = 'acme'; Plugin = 'acme' })
  $run = Invoke-Scenario $machine $all '' "`n"
  Assert-Match $run.Out '\| Nova +\| \S+ +\| acme 3\.0\.0 \+ agentlayer 2\.0\.0 +\|'
}

Test-Case 'a marketplace given as a URL is shown as one quoted argument' {
  $machine = New-SetUpMachine
  $null = New-AdaFolder $machine
  $url = 'https://example.test/acme/plugins.json?ref=main&format=git'
  $run = Invoke-Scenario $machine $all "`$Name = 'Ada'; `$Team = 'acme'; `$Repo = '$url'; `$List = `$true"
  Assert-Contains $run.Out "--marketplace '$url' -s local"
}

Test-Case 'the guide parses' {
  $errors = $null
  [System.Management.Automation.Language.Parser]::ParseFile($guide, [ref]$null, [ref]$errors) | Out-Null
  Assert-Equal $errors.Count 0
}

Test-Case 'off Windows the guide stops at the first step' {
  $machine = New-Machine
  $run = Invoke-Scenario $machine $all '$List = $true' '' $false
  Assert-Equal $run.Code 1
  Assert-Contains $run.Out 'This system'
  Assert-NotContains $run.Out 'Git for Windows'
}

Test-Case 'a plugin that is installed but turned off gets the command to turn it on' {
  $machine = New-SetUpMachine
  $cache = New-PluginFolder $machine 'cache-off' -Packages
  Set-Plugins $machine @(@{ Home = (Join-Path $machine.Agents 'Oppi'); Root = $cache; Source = 'agentlayer'; Enabled = $false })
  $run = Invoke-Scenario $machine $all '$List = $true'
  Assert-Contains $run.Out 'but turned off'
  Assert-Contains $run.Out 'claude plugin enable agentlayer@agentlayer -s local'
  Assert-Match $run.Out '\| Oppi +\| \S+ +\| turned off +\|'
}

Test-Case 'the table shows the plugin''s version, and a home behind it gets the upgrade line' {
  $machine = New-SetUpMachine
  $cache = New-PluginFolder $machine 'cache-new' -Packages
  New-Item -ItemType Directory -Force -Path (Join-Path $cache '.claude-plugin') | Out-Null
  @{ name = 'agentlayer'; version = '1.2.9' } | ConvertTo-Json | Set-Content (Join-Path $cache '.claude-plugin' 'plugin.json')
  $oppi = Join-Path $machine.Agents 'Oppi'
  @{ plugin = 'agentlayer'; templateVersion = '1.2.8' } | ConvertTo-Json | Set-Content (Join-Path $oppi '.state' 'version.json')
  Set-Plugins $machine @(@{ Home = $oppi; Root = $cache; Source = 'agentlayer' })
  $run = Invoke-Scenario $machine $all
  Assert-Match $run.Out '\| Oppi +\| \S+ +\| 1\.2\.9 +\|'
  Assert-Contains $run.Out "Oppi's home is set up for 1.2.8 and its plugin is 1.2.9"
}

Test-Case 'a folder with a quote in its name is shown so a pasted command keeps it literal' {
  $machine = New-SetUpMachine
  $odd = Join-Path $machine.Base "O'Brien"
  $run = Invoke-Scenario $machine $all "`$HomeFolder = '$($odd -replace "'", "''")'; `$Marketplace = `$true; `$List = `$true"
  Assert-Contains $run.Out "New-Item -ItemType Directory -Force '$($odd -replace "'", "''")'"
}

Test-Case 'a home with its own Claude subscription starts with agent' {
  $machine = New-SetUpMachine
  $secrets = Join-Path $machine.Agents 'Oppi' '.state' 'secrets'
  New-Item -ItemType Directory -Force -Path $secrets | Out-Null
  '{}' | Set-Content (Join-Path $secrets '.env.claude.json')
  $run = Invoke-Scenario $machine $all
  Assert-Contains $run.Out "; agent"
  Assert-Match $run.Out '\| Oppi +\| \S+ +\| [^|]+\| token +\| agent +\|'
}

Test-Case '-Prereqs ticks the apps and tools, then stops before any agent' {
  $machine = New-SetUpMachine
  $run = Invoke-Scenario $machine $all '$Prereqs = $true; $Marketplace = $true'
  Assert-Equal $run.Code 0
  Assert-Contains $run.Out 'A guide, not an installer'
  Assert-Contains $run.Out '===OPPI==='
  Assert-NotContains $run.Out 'What would you like to do?'
  Assert-Contains $run.Out 'Your PC is ready for an agent.'
  Assert-NotContains $run.Out 'Plugin for'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case '2 in the menu prepares the PC only' {
  $machine = New-SetUpMachine
  Remove-Item -Recurse -Force (Join-Path $machine.Agents 'Oppi')
  $run = Invoke-Scenario $machine $all '' '2'
  Assert-Contains $run.Out 'What would you like to do?'
  Assert-Contains $run.Out 'Your PC is ready for an agent.'
  Assert-NotContains $run.Out 'Plugin for'
}

Test-Case 'with an agent here, the menu names it and Enter checks it' {
  $machine = New-SetUpMachine
  $run = Invoke-Scenario $machine $all '' "`n"
  Assert-Contains $run.Out 'You have one agent: Oppi.'
  Assert-Contains $run.Out 'Check my agents'
  Assert-NotContains $run.Out 'Prepare this PC'
  Assert-Match $run.Out '\| Oppi +\| '
  Assert-Contains $run.Out 'All set.'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case '2 beside an agent asks for a new name and guides its folder' {
  $machine = New-SetUpMachine
  $run = Invoke-Scenario $machine $all '' "2`n`n`n`nAda"
  Assert-Contains $run.Out 'How will you use AgentLayer?'
  Assert-Contains $run.Out 'What should your new agent be called?'
  Assert-NotContains $run.Out '[Oppi]'
  Assert-Contains $run.Out "Ada's folder"
  Assert-NotContains $run.Out 'Plugin for Oppi'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'a name an agent already has is refused for a new one' {
  $machine = New-SetUpMachine
  $run = Invoke-Scenario $machine $all '' "2`n`n`n`nOppi"
  Assert-Contains $run.Out 'Oppi is already an agent: pick another name.'
  Assert-Contains $run.Out 'Stopped here.'
  Assert-Equal $run.Code 0
}

Test-Case 'q in the menu quits before any step' {
  $machine = New-Machine
  $run = Invoke-Scenario $machine $all '' 'q'
  Assert-Equal $run.Code 0
  Assert-Contains $run.Out 'Stopped here.'
  Assert-NotContains $run.Out 'This system'
}

# --- An agent that runs in Codex ---

$onlyCodex = $all.Clone()
$onlyCodex.Remove('claude')
$onlyCodex.codex = '0.180.0'

# What Codex's own config says, as the guide reads it: $Version installed from a marketplace, or from $Clone; or nothing.
function Get-CodexParams($Machine, [string]$Version = '', [string]$Clone = '', [string]$Market = 'agentlayer', [switch]$TooOld) {
  $copy = Join-Path $Machine.Base 'state' 'plugin'
  $cache = Join-Path $Machine.Base 'codex-cache' $Version
  if ($Version -and -not $TooOld) {
    $scripts = Join-Path $cache 'skills' 'init' 'scripts'
    New-Item -ItemType Directory -Force -Path $scripts | Out-Null
    '' | Set-Content (Join-Path $scripts 'codex-connect.ts')
  }
  $found = if ($Version) {
    "[pscustomobject]@{ markets = @(); market = '$Market'; enabled = `$true; source = 'https://github.com/AgentLayer1/agentlayer-agent-marketplace.git'; version = '$Version'; clone = '$Clone'; cache = '$cache'; extra = @() }"
  } else { '$null' }
  "`$Script:CodexCopy = '$copy'; function Get-CodexPlugin { $found }"
}

# The fixed copy codex-connect.ts makes, which says where it came from.
function New-CodexCopy($Machine, [string]$Version, [string]$Market = 'agentlayer') {
  $copy = New-PluginFolder $Machine 'state/plugin' -Packages -Version $Version
  @{ marketplace = $Market } | ConvertTo-Json | Set-Content (Join-Path $copy '.codex-marketplace.json')
  $copy
}

function Connect-ToCodex([string]$Folder, [string]$Root) {
  foreach ($part in '.claude', '.codex') { New-Item -ItemType Directory -Force -Path (Join-Path $Folder $part) | Out-Null }
  '{}' | Set-Content (Join-Path $Folder '.claude' 'settings.json')
  @{ command = "bun `"$(Join-Path $Root 'src' 'cli.ts')`" guard" } | ConvertTo-Json | Set-Content (Join-Path $Folder '.codex' 'hooks.json')
  "[mcp_servers.agentlayer]`nargs = ['$(Join-Path $Root 'src' 'server.ts')']" | Set-Content (Join-Path $Folder '.codex' 'config.toml')
}

Test-Case 'a version of the plugin too old to connect an agent is brought up to date first' {
  $machine = New-Machine
  $null = New-AdaFolder $machine
  $run = Invoke-Scenario $machine $onlyCodex "`$Name = 'Ada'; `$Marketplace = `$true; `$List = `$true; $(Get-CodexParams $machine '1.8.1' -TooOld)"
  Assert-Contains $run.Out 'but 1.8.1 is too old'
  Assert-Contains $run.Out 'codex plugin marketplace upgrade agentlayer'
  Assert-NotContains $run.Out 'codex-connect.ts'
}

Test-Case 'with only Codex installed, the guide asks for no Claude Code and adds the plugin to Codex' {
  $machine = New-Machine
  $null = New-AdaFolder $machine
  $run = Invoke-Scenario $machine $onlyCodex "`$Name = 'Ada'; `$Marketplace = `$true; `$List = `$true; $(Get-CodexParams $machine)"
  Assert-Equal $run.Code 1
  Assert-Contains $run.Out 'Runs in · Codex'
  Assert-NotContains $run.Out 'Claude Code is where the agent runs'
  Assert-Contains $run.Out 'codex plugin marketplace add AgentLayer1/agentlayer-agent-marketplace'
  Assert-Contains $run.Out 'codex plugin add agentlayer@agentlayer'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'with both apps, the guide asks which runs the agent, and -App answers it' {
  $machine = New-Machine
  $both = $onlyCodex.Clone()
  $both.claude = '2.1.357'
  $null = New-AdaFolder $machine
  $asked = Invoke-Scenario $machine $both "`$Name = 'Ada'; `$Marketplace = `$true; $(Get-CodexParams $machine)" 'q'
  Assert-Contains $asked.Out 'Which app will run your agent?'
  $told = Invoke-Scenario $machine $both "`$Name = 'Ada'; `$Marketplace = `$true; `$List = `$true; $(Get-CodexParams $machine)" '' $true '-App codex'
  Assert-NotContains $told.Out 'Which app will run your agent?'
  Assert-Contains $told.Out 'Runs in · Codex'
  $wrong = Invoke-Scenario $machine $both '' '' $true '-App gemini'
  Assert-Equal $wrong.Code 2
  $team = Invoke-Scenario $machine $both '' '' $true '-App codex -Team acme -Repo acme/market'
  Assert-Equal $team.Code 2
  $settled = Invoke-Scenario $machine $both "`$Name = 'Ada'; `$List = `$true" '' $true '-Team acme -Repo acme/market'
  Assert-Contains $settled.Out 'Runs in · Claude Code'
}

Test-Case 'a marketplace install makes the fixed copy, then connects the folder to it' {
  $machine = New-Machine
  $ada = New-AdaFolder $machine
  $params = "`$Name = 'Ada'; `$Marketplace = `$true; `$List = `$true; $(Get-CodexParams $machine '1.9.0')"
  $first = Invoke-Scenario $machine $onlyCodex $params
  Assert-Contains $first.Out 'not made yet'
  Assert-Match $first.Out 'bun \S+codex-cache\S+codex-connect\.ts'
  $copy = New-CodexCopy $machine '1.9.0'
  $second = Invoke-Scenario $machine $onlyCodex $params
  Assert-Contains $second.Out 'not connected yet'
  Assert-Contains $second.Out "codex-connect.ts --home $ada"
  Connect-ToCodex $ada $copy
  $ready = Invoke-Scenario $machine $onlyCodex "`$Name = 'Ada'; `$Marketplace = `$true; `$Packs = 'none'; $(Get-CodexParams $machine '1.9.0')"
  Assert-Equal $ready.Code 0
  Assert-Contains $ready.Out "codex '`$agentlayer:init name=Ada'"
  Assert-Contains $ready.Out 'trust them'
}

Test-Case 'a copy from another marketplace is changed over, and one ahead of Codex is left' {
  $machine = New-Machine
  $null = New-AdaFolder $machine
  $copy = New-CodexCopy $machine '1.10.0' 'acme'
  $params = "`$Name = 'Ada'; `$Marketplace = `$true; `$List = `$true; $(Get-CodexParams $machine '1.9.0')"
  $other = Invoke-Scenario $machine $onlyCodex $params
  Assert-Contains $other.Out 'from the acme marketplace, and Codex has the plugin from agentlayer'
  Assert-Match $other.Out 'codex-connect\.ts --switch'
  Remove-Item -Force (Join-Path $copy '.codex-marketplace.json')
  Assert-Contains (Invoke-Scenario $machine $onlyCodex $params).Out 'from an unknown marketplace'
  $null = New-CodexCopy $machine '1.10.0'
  $ahead = Invoke-Scenario $machine $onlyCodex $params
  Assert-NotContains $ahead.Out 'not made yet'
  Assert-NotContains $ahead.Out 'and Codex has'
  Assert-Contains $ahead.Out 'not connected yet'
}

Test-Case 'a folder in Windows'' long form, or through a link, is the same folder' {
  $machine = New-Machine
  . $guide
  $folder = New-Item -ItemType Directory -Force -Path (Join-Path $machine.Base 'clone')
  $link = New-Item -ItemType SymbolicLink -Path (Join-Path $machine.Base 'link') -Target $folder.FullName
  Assert-Equal (Test-SameFolder $link.FullName $folder.FullName) $true
  Assert-Equal (Get-RealPath '\\?\C:\code\plugin') 'C:\code\plugin'
  Assert-Equal (Get-RealPath '\\?\UNC\nas\code') '\\nas\code'
}

Test-Case 'a clone is checked for its packages, with no copy made of it' {
  $machine = New-Machine
  $null = New-AdaFolder $machine
  $clone = New-PluginFolder $machine 'clone' -Clone
  $run = Invoke-Scenario $machine $onlyCodex "`$Name = 'Ada'; `$Dev = `$true; `$Clone = '$clone'; `$List = `$true; $(Get-CodexParams $machine '1.9.0' $clone 'agentlayer-dev')"
  Assert-Contains $run.Out 'bun install'
  Assert-NotContains $run.Out 'fixed copy'
}

Test-Case 'an agent here that runs in Codex is checked there, and the table starts it with codex' {
  $machine = New-Machine
  $oppi = New-Home $machine 'Oppi'
  $copy = New-CodexCopy $machine '1.9.0'
  Connect-ToCodex $oppi $copy
  @{ plugin = 'agentlayer'; templateVersion = '1.8.1' } | ConvertTo-Json | Set-Content (Join-Path $oppi '.state' 'version.json')
  $run = Invoke-Scenario $machine $onlyCodex "`$Check = `$true; $(Get-CodexParams $machine '1.9.0')"
  Assert-Equal $run.Code 0
  Assert-Match $run.Out '\| Oppi +\| \S+ +\| 1\.9\.0 +\| login +\| codex +\|'
  Assert-Contains $run.Out 'run $agentlayer:upgrade'
  $behind = Invoke-Scenario $machine $onlyCodex "`$Check = `$true; `$Name = 'Oppi'; $(Get-CodexParams $machine '1.10.0')"
  Assert-Equal $behind.Code 0
  Assert-NotContains $run.Out 'Claude Code'
  '' | Set-Content (Join-Path $oppi '.codex' 'config.toml')
  Assert-Contains (Invoke-Scenario $machine $onlyCodex "`$Check = `$true; $(Get-CodexParams $machine '1.9.0')").Out 'only partly connected'
}

Test-Case 'the script Bun reads Codex''s config with holds no double quote, which older PowerShell 7 drops' {
  . $guide
  Assert-NotContains ((Get-Command Get-CodexPlugin).Definition -replace '(?s)^.*?@''(.*?)''@.*$', '$1') '"'
}

# A footprint for the scenario's agents: the list as text, every item, and the first agent's own.
function Set-Footprint($Machine, [string[]]$Homes, [object[]]$Items, [object[]]$Own) {
  "  What AgentLayer put on this machine  · 9.9.9`n  $(Split-Path $Homes[0] -Leaf)’s own" | Set-Content (Join-Path $Machine.Base 'footprint.txt')
  @{ homes = $Homes; remaining = $Homes; items = $Items } | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $Machine.Base 'footprint.json')
  @{ homes = $Homes; home = $Homes[0]; remaining = @($Homes | Select-Object -Skip 1); items = $Own } | ConvertTo-Json -Depth 8 |
    Set-Content (Join-Path $Machine.Base 'footprint-home.json')
}

function New-RemovalMachine {
  $machine = New-Machine
  $cache = New-PluginFolder $machine 'cache' -Packages
  New-Item -ItemType Directory -Force -Path (Join-Path $cache 'src') | Out-Null
  '' | Set-Content (Join-Path $cache 'src' 'cli.ts')
  $nova = New-Home $machine 'Nova'
  $oppi = New-Home $machine 'Oppi'
  Set-Plugins $machine @(@{ Home = $nova; Root = $cache; Source = 'agentlayer' }, @{ Home = $oppi; Root = $cache; Source = 'agentlayer' })
  $install = @{ id = "claude-install:$nova"; group = 'agent'; home = $nova; area = 'Claude Code'; title = 'The plugin, installed for this agent'; why = 'Loads AgentLayer here.'; path = $nova; removal = @{ kind = 'command'; commands = @("Set-Location '$nova'; claude plugin uninstall agentlayer@agentlayer -s local") } }
  $folder = @{ id = "folder:$nova"; group = 'agent'; home = $nova; area = 'Folder'; title = "The agent's own folder"; why = 'Your files.'; path = $nova; removal = @{ kind = 'folder'; commands = @("Remove-Item -Recurse -Force -LiteralPath '$nova'") } }
  $shared = @{ id = 'claude-marketplace:agentlayer'; group = 'shared'; area = 'Claude Code'; title = 'The agentlayer marketplace'; why = 'Where it installs from.'; path = $cache; removal = @{ kind = 'command'; commands = @('claude plugin marketplace remove agentlayer') } }
  Set-Footprint $machine @($nova, $oppi) @($install, $folder, $shared) @($install, $folder)
  $machine
}

Test-Case '-Uninstall -List prints what AgentLayer put here, asks nothing and changes nothing' {
  $machine = New-RemovalMachine
  $run = Invoke-Scenario $machine $all '$Uninstall = $true; $List = $true'
  Assert-Equal $run.Code 0
  Assert-Contains $run.Out 'A list, not an uninstaller'
  Assert-NotContains $run.Out 'A guide, not an installer'
  Assert-Contains $run.Out 'What AgentLayer put on this machine'
  Assert-NotContains $run.Out 'What would you like to do?'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'the welcome menu offers it last, and Just the list stops after the list' {
  $machine = New-RemovalMachine
  $run = Invoke-Scenario $machine $all '' "3`n"
  Assert-Contains $run.Out 'See what AgentLayer changed, and remove it'
  Assert-Contains $run.Out 'What AgentLayer put on this machine'
  Assert-Contains $run.Out 'Just the list'
  Assert-Contains $run.Out 'Stopped here.'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'removing one agent of two shows only its own items, keeps its folder on Enter, and names the one left' {
  $machine = New-RemovalMachine
  $run = Invoke-Scenario $machine $all '$Uninstall = $true' "21s`n"
  Assert-Equal $run.Code 0
  Assert-Contains $run.Out "Nova's own"
  Assert-Contains $run.Out 'The plugin, installed for this agent'
  Assert-Contains $run.Out "Keep Nova's folder?"
  Assert-Contains $run.Out 'Kept'
  Assert-Contains $run.Out 'Still here: Oppi.'
  Assert-NotContains $run.Out 'Shared by every agent'
  Assert-NotContains $run.Out 'The agentlayer marketplace'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'removing everything reaches what the agents share' {
  $machine = New-RemovalMachine
  $run = Invoke-Scenario $machine $all '$Uninstall = $true' "3s`ns"
  Assert-Equal $run.Code 0
  Assert-Contains $run.Out 'Shared by every agent'
  Assert-Contains $run.Out 'claude plugin marketplace remove agentlayer'
  Assert-NotContains $run.Out 'Still here:'
  Assert-Equal (Get-ChangingCalls $run).Count 0
}

Test-Case 'the guide ends with the line the front door checks it arrived whole by' {
  Assert-Equal (Get-Content $guide -Tail 1) '# agentlayer:end'
}

Test-Case 'each part the guide loads ends with that line too' {
  $parts = @(Get-ChildItem (Join-Path $PSScriptRoot '..' '..' 'install' 'windows') -Filter '*.ps1')
  Assert-Equal ($parts.Count -gt 0) $true
  foreach ($part in $parts) { Assert-Equal (Get-Content $part.FullName -Tail 1) '# agentlayer:end' }
}

Write-Host ''
Write-Host "  $passed pass, $($failures.Count) fail"
foreach ($failure in $failures) { Write-Host "  - $failure" -ForegroundColor Red }
exit ([int]($failures.Count -gt 0))
