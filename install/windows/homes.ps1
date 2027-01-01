# Homes and the plugin, read-only: which folders are agents, which copy of the plugin each loads, and the pickers.
# Loaded by ../windows.ps1.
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

# The folder a path leads to, links followed. Codex saves a folder in Windows' long form, `\\?\C:\…`.
function Get-RealPath([string]$Folder) {
  $plain = $Folder -replace '^\\\\\?\\(UNC\\)?', $(if ($Folder -like '\\[?]\UNC\*') { '\\' } else { '' })
  $found = Get-Item -LiteralPath $plain -Force -ErrorAction SilentlyContinue
  if (-not $found) { return $plain }
  $target = $found.ResolveLinkTarget($true)
  $(if ($target) { $target.FullName } else { $found.FullName }).TrimEnd('\', '/')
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

# The copy of a plugin (agentlayer unless named, from that marketplace when one is named) a folder uses: its own entry, a
# user-wide one, or Codex's for an agent that runs there.
function Get-PluginFor([string]$Folder, [string]$Plugin = $Script:Plugin, [string]$Market = '') {
  if ($Plugin -eq $Script:Plugin -and (Test-CodexWired $Folder) -and (Get-HostOf $Folder) -eq 'codex') { return Get-CodexCopyFor }
  Get-ClaudePluginFor $Folder $Plugin $Market
}

function Get-ClaudePluginFor([string]$Folder, [string]$Plugin = $Script:Plugin, [string]$Market = '') {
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
    $copy = Get-ClaudePluginFor $folder $top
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

# A pinned AGENT_HOME makes the agent's app use that home wherever it starts; a pin at this agent's own folder is fine.
function Get-PinProblem([string]$Target) {
  $pin = $env:AGENT_HOME
  $where = 'in your shell'
  $settings = Join-Path $(if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }) 'settings.json'
  if (-not $pin -and (Test-Path $settings) -and (Get-HostOf $Target) -eq 'claude') {
    try { $pin = [string](Get-Content $settings -Raw | ConvertFrom-Json).env.AGENT_HOME } catch { $pin = '' }
    $where = 'in your Claude Code settings'
  }
  if (-not $pin) { return '' }
  $pin = $pin -replace '^~', $HOME
  if ((Test-Path $Target) -and (Test-Path $pin) -and (Resolve-Path $pin).Path -eq (Resolve-Path $Target).Path) { return '' }
  "AGENT_HOME is set to $pin $where, so your agent would use that home instead of $Target. Remove the pin, then run the guide again."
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
# agentlayer:end
