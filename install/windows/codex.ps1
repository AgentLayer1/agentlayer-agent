# Codex: which app runs an agent, and what one that runs in Codex needs.
# Loaded by ../windows.ps1.
# --- Which app runs the agent ---

# The one copy every agent runs where Codex has the plugin from a marketplace (src/upgrade/plugin-copy.ts).
$Script:CodexCopy = Join-Path $HOME '.local' 'state' $Script:Plugin 'plugin'
# The apps the steps ask for: the new agent's, or those the agents here run in.
$Script:Needs = @()

function Get-HostLabel([string]$App) { if ($App -eq 'codex') { 'Codex' } else { 'Claude Code' } }

# A skill by the name its app starts it with.
function Format-Skill([string]$App, [string]$Skill) { "$(if ($App -eq 'codex') { '$' } else { '/' })$($Script:Plugin):$Skill" }

function Test-CodexWired([string]$Folder) { Test-Path (Join-Path $Folder '.codex' 'hooks.json') }

# What runs an agent: the app picked for the one being set up; for one that's here, Claude Code until it is wired for
# Codex, then the app saved for its sessions, else Claude Code when it loads the plugin there.
function Get-HostOf([string]$Folder) {
  if ($Script:NewHome -and $Folder -eq $Script:NewHome) { $Script:App }
  elseif (-not (Test-CodexWired $Folder)) { 'claude' }
  elseif ((Get-JsonField (Join-Path $Folder '.state' 'ledger' 'host.json') 'sessions') -eq 'codex') { 'codex' }
  elseif (Get-ClaudePluginFor $Folder) { 'claude' }
  else { 'codex' }
}

# One app is enough. With both installed, or neither, the new agent's is asked for; the other can be added later. Agents
# already here keep the one each runs in, whatever a parameter says.
function Read-HostChoice([string[]]$Homes, [bool]$Asking) {
  if (-not $Asking) {
    $Script:Needs = @($Homes | ForEach-Object { Get-HostOf $_ } | Select-Object -Unique)
    $Script:App = if ($Script:Needs.Count -eq 1) { $Script:Needs[0] } else { '' }
    return
  }
  if (-not $Script:App) {
    $claude = [bool](Get-Command 'claude' -ErrorAction SilentlyContinue)
    $codex = [bool](Get-Command 'codex' -ErrorAction SilentlyContinue)
    if ($claude -and -not $codex) { $Script:App = 'claude' }
    elseif ($codex -and -not $claude) { $Script:App = 'codex' }
    else {
      $choice = Read-Choice "Which app will run your agent?`nOne is enough, on the plan you already pay for. The agent can use the other later." @(
        "Claude Code`twith a Claude plan", "Codex`twith a ChatGPT plan")
      $Script:App = if ($choice -eq 2) { 'codex' } else { 'claude' }
    }
  }
  $Script:Needs = @($Script:App)
  Write-Done 'Runs in' (Get-HostLabel $Script:App)
}

function Invoke-HostSteps {
  if ($Script:Needs -contains 'claude') {
    $null = Invoke-Step 'Claude Code' 'required' { Test-Tool 'claude' $Script:MinClaude } {
      if ($Script:Detail -like '* is older than *') { Write-Para "The plugin needs Claude Code $($Script:MinClaude) or later."; Write-Box @("$(Format-Tool 'claude') update") }
      else { Write-Para 'Claude Code is where the agent runs. Follow the Windows install on its setup page.'; Write-Link 'https://code.claude.com/docs/en/setup' }
    }
  }
  if ($Script:Needs -contains 'codex') {
    $null = Invoke-Step 'Codex' 'required' { Test-Tool 'codex' $Script:MinCodex } {
      if ($Script:Detail -like '* is older than *') { Write-Para "The plugin needs Codex $($Script:MinCodex) or later."; Write-Box @("$(Format-Tool 'codex') update") }
      else { Write-Para 'Codex is where the agent runs. Follow the Windows install on its page, then start it once and sign in with your ChatGPT account.'; Write-Link 'https://developers.openai.com/codex/cli' }
    }
  }
}

# --- The plugin in Codex (read-only) ---

function Get-CodexFolder { if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' } }

# The operator's own Codex config says which copy is installed, never a file in an agent's folder. Bun reads the TOML.
# $null when Codex has none. Clone is the plugin's folder when its marketplace is one on this PC; Cache is Codex's own
# copy; Extra names other copies turned on. The script holds no double quote, which older releases of PowerShell 7 drop
# on the way to a program.
function Get-CodexPlugin {
  $script = @'
const { readFileSync, readdirSync } = require('node:fs');
const { join, resolve } = require('node:path');
const [dir, base] = process.argv.slice(1);
const config = Bun.TOML.parse(readFileSync(join(dir, 'config.toml'), 'utf8'));
const markets = Object.entries(config.marketplaces ?? {}).map(([name, from]) => ({ name, source: from.source ?? '' }));
const copies = Object.entries(config.plugins ?? {})
  .filter(([id]) => id.startsWith(`${base}@`))
  .map(([id, entry]) => ({ market: id.slice(base.length + 1), enabled: entry?.enabled !== false }))
  .sort((one, other) => Number(other.enabled) - Number(one.enabled));
const [copy] = copies;
if (!copy) { console.log(JSON.stringify({ markets })); process.exit(0); }
const from = config.marketplaces?.[copy.market] ?? {};
const json = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } };
const isLocal = from.source_type === 'local';
const entry = isLocal ? json(join(from.source, '.agents', 'plugins', 'marketplace.json'))?.plugins?.find((item) => item.name === base) : undefined;
const cache = join(dir, 'plugins', 'cache', copy.market, base);
const versions = (() => { try { return readdirSync(cache); } catch { return []; } })().sort((one, other) => one.localeCompare(other, 'en', { numeric: true }));
const version = versions.at(-1) ?? '';
console.log(JSON.stringify({
  markets, market: copy.market, enabled: copy.enabled, source: from.source ?? '', version,
  clone: isLocal ? resolve(from.source.replace(/^\\\\\?\\/, ''), entry?.source?.path ?? '.') : '',
  cache: version ? join(cache, version) : '',
  extra: copies.slice(1).filter((item) => item.enabled).map((item) => item.market)
}));
'@
  $folder = Get-CodexFolder
  if (-not (Test-Path (Join-Path $folder 'config.toml'))) { return $null }
  try { (bun -e $script $folder $Script:Plugin 2>$null) -join "`n" | ConvertFrom-Json } catch { $null }
}

# The same facts in the shape every step reads, for an agent that runs in Codex. Its code is a clone, or the fixed copy.
function Get-CodexCopyFor {
  $found = Get-CodexPlugin
  if (-not $found -or -not $found.market) { return $null }
  [pscustomobject]@{
    Folder = '*'; Plugin = $Script:Plugin; Source = $found.market; Enabled = [bool]$found.enabled; Scope = 'user'
    Dev = [bool]$found.clone; RunsOn = $found.market
    Root = $(if ($found.clone) { $found.clone } else { $Script:CodexCopy })
    Codex = $found
  }
}

# An agent with a Codex account of its own: one of the account records names its folder.
function Test-CodexAccount([string]$Folder) {
  $records = @(Get-ChildItem -Directory (Split-Path $Script:CodexCopy) -Filter '*.codex' -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName 'agent-home' })
  @($records | Where-Object { (Test-Path $_) -and ([string](Get-Content $_ -Raw)).Trim() -eq (Get-RealPath $Folder) }).Count -gt 0
}

# What starts an agent that runs in Codex.
function Get-CodexLauncher([string]$Folder) { if (Test-CodexAccount $Folder) { 'agent --codex' } else { Format-Tool 'codex' } }

# --- The steps of an agent that runs in Codex ---

# Codex records a GitHub marketplace by its full address.
function Test-SameRepo([string]$Have, [string]$Want) {
  $short = { param($Address) ($Address -replace '^https://github\.com/', '') -replace '\.git$', '' }
  (& $short $Have) -eq (& $short $Want)
}

function Test-CodexPluginStep {
  $plan = $Script:Chosen
  $script:found = Get-CodexCopyFor
  if (-not $script:found) { $Script:Detail = 'not installed in Codex'; return $false }
  $codex = $script:found.Codex
  $Script:Detail = if ($codex.clone) { "dev install from $($codex.clone)" } else { "from the $($codex.market) marketplace" }
  if ($plan.Strict -and $plan.Clone -and -not (Test-SameFolder $codex.clone $plan.Clone)) { $Script:Detail += ', not your clone'; return $false }
  if ($plan.Strict -and -not $plan.Clone -and ($codex.clone -or ($plan.Repo -and -not (Test-SameRepo $codex.source $plan.Repo)))) {
    $Script:Detail += ', not the marketplace you picked'
    return $false
  }
  if (-not $script:found.Enabled) { $Script:Detail += ', but turned off'; return $false }
  if (-not $codex.clone -and -not $codex.version) { $Script:Detail += ', but not fetched yet'; return $false }
  # The next step runs this from Codex's copy; a release before it can't make the fixed one.
  if (-not $codex.clone -and -not (Test-Path (Join-Path $codex.cache 'skills' 'init' 'scripts' 'codex-connect.ts'))) {
    $Script:Detail += ", but $($codex.version) is too old"
    return $false
  }
  if (@($codex.extra).Count) { $Script:Detail += ', beside a second copy'; return $false }
  $true
}

function Show-CodexPluginStep {
  $plan = $Script:Chosen
  $codex = Format-Tool 'codex'
  $name = $Script:Plugin
  $lines = @()
  if ($Script:Detail -like '*but turned off' -or $Script:Detail -like '*but not fetched yet') {
    Write-Para "Codex knows the plugin but can't load it yet. This fetches it and turns it on:"
    Write-Box @("$codex plugin add $name@$($script:found.Source)")
    return
  }
  if ($Script:Detail -like '*is too old') {
    Write-Para "Codex updates plugins by itself, and hasn't fetched the version this guide needs. This fetches it now:"
    Write-Box @("$codex plugin marketplace upgrade $($script:found.Source)", "$codex plugin add $name@$($script:found.Source)")
    return
  }
  if ($Script:Detail -like '*beside a second copy') {
    Write-Para 'Codex has more than one copy of the plugin turned on, and each would load. Every agent here that runs in Codex shares this, so keep the one you picked and take the rest out:'
    Write-Box @($script:found.Codex.extra | ForEach-Object { "$codex plugin remove $name@$_" })
    return
  }
  if ($script:found) {
    Write-Para 'Codex has the plugin from somewhere else. Codex installs a plugin for every folder, so this changes it for each agent here that runs in Codex. The first line takes the old one out.'
    $lines += "$codex plugin remove $name@$($script:found.Source)"
  } else {
    Write-Para 'This adds the plugin to Codex. Codex installs a plugin for every folder, but it only acts as an agent in a folder that is one.'
  }
  $known = @((Get-CodexPlugin).markets | Where-Object { $_ })
  # Codex adds no marketplace under a name it has from somewhere else, so that one is taken out first.
  $freed = {
    param($Name, $From)
    $taken = $known | Where-Object { $_.name -eq $Name -and -not (Test-SameRepo $_.source $From) -and -not (Test-SameFolder $_.source $From) }
    if ($taken) { "$codex plugin marketplace remove $Name" }
  }
  if ($plan.Clone) {
    $lines += @(& $freed $($plan.Source) $plan.Clone)
    $lines += "$codex plugin marketplace add $(Format-Path $plan.Clone)"
    $lines += "$codex plugin add $name@$($plan.Source)"
  } elseif (-not $plan.Repo -or $plan.Repo -eq $Script:MarketplaceRepo) {
    $lines += @(& $freed $Script:MarketplaceName $Script:MarketplaceRepo)
    $lines += "$codex plugin marketplace add $($Script:MarketplaceRepo)"
    $lines += "$codex plugin add $name@$($Script:MarketplaceName)"
  } else {
    $named = $known | Where-Object { Test-SameRepo $_.source $plan.Repo } | Select-Object -First 1
    if ($named) { $lines += "$codex plugin add $name@$($named.name)" }
    else {
      Write-Para 'Run this, then press Enter: the next line needs the name Codex gives that marketplace.'
      if ($known) { Write-Para "If Codex says the name is taken, take the old one out first: $codex plugin marketplace remove and that name." }
      $lines += "$codex plugin marketplace add $(Format-Path $plan.Repo)"
    }
  }
  Write-Box $lines
}

# The marketplace the copy came from, when it isn't the one Codex has the plugin from now.
function Get-CopyElsewhere {
  $from = Get-JsonField (Join-Path $Script:CodexCopy '.codex-marketplace.json') 'marketplace'
  if ($from -ne $script:found.Codex.market) { if ($from) { "the $from marketplace" } else { 'an unknown marketplace' } }
}

function Test-CodexCopyStep {
  $want = $script:found.Codex.version
  if (-not (Test-Path $Script:CodexCopy)) { $Script:Detail = 'not made yet'; return $false }
  $from = Get-CopyElsewhere
  if ($from) { $Script:Detail = "from $from, and Codex has the plugin from $($script:found.Codex.market)"; return $false }
  $have = Get-JsonField (Join-Path $Script:CodexCopy '.claude-plugin' 'plugin.json') 'version'
  # A new agent's first session reads Codex's newest skills, so its copy is that version; one already here moves to it
  # with its own upgrade.
  if (-not $have -or ($Script:NewHome -and (Test-Behind $have $want))) { $Script:Detail = "still $(if ($have) { $have } else { 'unreadable' }), and Codex has $want"; return $false }
  if (-not (Test-Packages $Script:CodexCopy)) { $Script:Detail = "$have, but its packages aren't installed"; return $false }
  $Script:Detail = $have
  $true
}

function Show-CodexCopyStep {
  Write-Para 'Codex updates plugins by itself and deletes the old folder, even while an agent is using it. So your agents run from a copy that stays put, which only an upgrade changes. This makes it, with its packages and the browser the web tools use: about 300 MB the first time.'
  Write-Box @("$(Format-Tool 'bun') $(Format-Path (Join-Path $script:found.Codex.cache 'skills' 'init' 'scripts' 'codex-connect.ts'))$(if ((Test-Path $Script:CodexCopy) -and (Get-CopyElsewhere)) { ' --switch' })")
}

function Test-CodexWiringStep([string]$Target, [string]$Root) {
  if (-not (Test-Path (Join-Path $Target '.claude' 'settings.json')) -or -not (Test-CodexWired $Target)) { $Script:Detail = 'not connected yet'; return $false }
  # A Windows path is escaped in one file and not always in the other, so both spellings count.
  $hooks = [string](Get-Content (Join-Path $Target '.codex' 'hooks.json') -Raw)
  $cli = Join-Path $Root 'src' 'cli.ts'
  $config = [string](Get-Content (Join-Path $Target '.codex' 'config.toml') -Raw -ErrorAction SilentlyContinue)
  $server = Join-Path $Root 'src' 'server.ts'
  $names = { param($Text, $File) $Text.Contains($File) -or $Text.Contains($File.Replace('\', '\\')) }
  if (-not (& $names $hooks $cli) -or -not (& $names $config $server)) { $Script:Detail = 'only partly connected, or to another copy of the plugin'; return $false }
  $true
}

function Show-CodexWiringStep([string]$Target, [string]$Root) {
  Write-Para "This writes the agent's settings into its folder: what it may run, read and reach, and the plugin's tools and hooks for Codex. It prints what it wrote, and the line that puts anything back."
  Write-Box @("$(Format-Tool 'bun') $(Format-Path (Join-Path $Root 'skills' 'init' 'scripts' 'codex-connect.ts')) --home $(Format-Path $Target)")
}

# The plugin folders already checked, this agent's added: agents on one copy share it, so it is checked once.
function Invoke-CodexSteps([string]$Target, [string[]]$Roots) {
  $name = Split-Path $Target -Leaf
  if (-not (Invoke-Step "Plugin for $name" 'required' { Test-CodexPluginStep } { Show-CodexPluginStep })) { return $Roots }
  $root = $script:found.Root
  if ($Roots -notcontains $root) {
    $Roots = @($Roots) + $root
    $ready = if ($script:found.Dev) {
      Invoke-Step 'Packages' 'required' { Test-Packages $root } {
        Write-Para "The plugin's packages, and the browser its web tools use: about 300 MB the first time."
        Write-Box @("Set-Location $(Format-Path $root); $(Format-Tool 'bun') install")
      }
    } else { Invoke-Step "The plugin's fixed copy" 'required' { Test-CodexCopyStep } { Show-CodexCopyStep } }
    if (-not $ready) { return $Roots }
  }
  $null = Invoke-Step "Codex connection for $name" 'required' { Test-CodexWiringStep $Target $root } { Show-CodexWiringStep $Target $root }
  $Roots
}
# agentlayer:end
