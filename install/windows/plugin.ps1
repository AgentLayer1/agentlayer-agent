# The plugin step: what a folder has installed, against its plan, and the lines that fix it.
# Loaded by ../windows.ps1.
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
  $script:found = Get-ClaudePluginFor $Target $plan.Plugin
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
# agentlayer:end
