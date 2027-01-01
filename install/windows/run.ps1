# The run: the guide from its first question to the agent's last step.
# Loaded by ../windows.ps1.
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
  if ($Packs -and $Packs -notmatch '^(none|(media|search)(,(media|search))*)$') {
    Write-Host "  `"$Packs`" isn't a pack list: media, search, media,search or none." -ForegroundColor Red
    exit 2
  }
  if ($App -and $App -notin 'claude', 'codex') {
    Write-Host "  `"$App`" isn't an app the guide sets up: claude or codex." -ForegroundColor Red
    exit 2
  }
  if ($Team -and $App -eq 'codex') {
    Write-Host "  A team's plugin runs in Claude Code for now: leave out -App codex." -ForegroundColor Red
    exit 2
  }
  # A team's plugin settles the app, so nothing asks.
  if ($Team) { $Script:App = 'claude' }
  if ($Team -and -not $Dev -and -not $Repo) {
    Write-Host "  A team's plugin comes from the team's marketplace: add -Repo <owner/repo>, or -Dev with its clone." -ForegroundColor Red
    exit 2
  }
  $sourceGiven = $false
  if ($Dev) { $Script:PathChoice = 'dev'; $Script:CloneFolder = $Clone }
  elseif ($Marketplace -or $Repo) { $Script:PathChoice = 'marketplace'; $sourceGiven = $true }

  if ($Prereqs) { $Script:Goal = 'prereqs' }
  if ($Uninstall) { $Script:Goal = 'remove' }
  $homes = @(Find-Homes)
  # The list of what AgentLayer changed shows the wordmark in any mode: the list itself draws none in the guide.
  if ($Script:Mode -eq 'guide' -or $Script:Goal -eq 'remove') {
    Write-Banner 'Windows setup guide'
    # The removal flow draws its own panel, whether a flag or the menu chose it.
    if ($Script:Goal -ne 'remove') {
      Write-Panel 'A guide, not an installer' @(
        "Nothing here installs or changes anything by itself. It checks this PC one step at a time and shows what to do: a link to the maker's own site, or a command for you to read, copy and run yourself. Nothing needs to run as administrator.",
        'Run it again any time. Finished steps are simply ticked.'
      )
    }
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
  if ($Script:Goal -eq 'remove') { Invoke-Remove $homes }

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

  # Only the packs that need something on this PC or an account are asked about; setup offers the rest. They
  # belong to setting an agent up, or preparing a PC for one: checking agents already here never asks.
  $Script:SelectedPacks = $Packs
  $adding = $Name -or $HomeFolder -or $Script:NewAgent -or $homes.Count -eq 0
  $named = if ($HomeFolder) { [IO.Path]::GetFullPath($HomeFolder) } elseif ($Name) { Join-Path $Script:AgentsDir $Name } else { '' }
  if ($named -and (Get-HomePlugin $named) -eq $Script:Plugin) { Read-HostChoice @($named) $false }
  else { Read-HostChoice $homes ($adding -or $Script:Goal -eq 'prereqs') }
  $asked = -not $Script:SelectedPacks -and $Script:Mode -ne 'check' -and ($adding -or $Script:Goal -eq 'prereqs')
  if (-not $Script:SelectedPacks -and -not $asked) { $Script:SelectedPacks = 'none' }
  if ($asked) {
    $picked = @()
    $media = Read-Choice "Analyze YouTube links and video? (the Media pack)`nTranscripts of YouTube links from their captions, and screenshots from video. Transcribing a recording needs a Mac for now." @(
      "Yes, get it ready`tinstalls ffmpeg and uv", 'No, skip it')
    if ($media -eq 1) { $picked += 'media' }
    $search = Read-Choice "Better web search with Perplexity? (the Search pack)`nDated results with snippets, and recency, site and country filters. It needs a Perplexity account with API credits." @(
      "Not now`tsearch uses your host's built-in web search", "Yes, set it up`tan account and an API key")
    if ($search -eq 2) { $picked += 'search' }
    $Script:SelectedPacks = if ($picked.Count) { $picked -join ',' } else { 'none' }
  }
  if ($asked -or $Packs) { Write-Done 'Packs' $($Script:SelectedPacks -replace ',', ', ') }
  $mediaPack = ",$($Script:SelectedPacks)," -like '*,media,*'
  $searchPack = ",$($Script:SelectedPacks)," -like '*,search,*'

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
  Invoke-HostSteps
  $null = Invoke-Step 'poppler' 'recommended' { Test-Tool 'pdftoppm' } {
    Write-Para 'poppler lets the agent read PDFs.'
    Write-Box @('winget install --id oschwartz10612.Poppler -e')
  }
  $null = Invoke-Step 'jq' 'recommended' { Test-Tool 'jq' } {
    Write-Para 'jq reads JSON on the command line, and agents reach for it often.'
    Write-Box @('winget install --id jqlang.jq -e')
  }
  $null = Invoke-Step 'uv' $(if ($mediaPack) { 'required' } else { 'recommended' }) { Test-Tool 'uv' } {
    Write-Para "uv runs the agent's Python scripts in a throwaway environment each time.$(if ($mediaPack) { ' The Media pack runs the latest yt-dlp through it to read YouTube links.' }) Follow the Windows install on its page, or run this:"
    Write-Box @('winget install --id astral-sh.uv -e')
    Write-Link 'https://docs.astral.sh/uv/getting-started/installation/'
  }
  $null = Invoke-Step 'gh' $(if ($dev) { 'recommended' } else { 'optional' }) { Test-Tool 'gh' } {
    Write-Para $(if ($dev) { "GitHub's command line. The agent's GitHub tools run through it: reviewing a pull request, replying to its comments, and the GitHub sweep. Skip it and those stop working." } else { "GitHub's command line. Only the GitHub pack needs it." })
    Write-Box @('winget install --id GitHub.cli -e')
  }
  if ($mediaPack) {
    $null = Invoke-Step 'ffmpeg' 'required' { Test-Tool 'ffmpeg' } {
      Write-Para 'ffmpeg pulls screenshots out of a video, and the audio out of a YouTube video to transcribe it.'
      Write-Box @('winget install --id Gyan.FFmpeg -e')
    }
  }
  if ($searchPack) {
    $null = Invoke-Step 'Perplexity account' 'optional' { Test-PerplexityKey $homes } {
      Write-Para 'Sign up at Perplexity, open its API settings, add API credits (billed per use, apart from any Perplexity subscription) and generate a key. Keep it handy: setup shows where it goes, and never asks for it in chat.'
      Write-Link 'https://perplexity.ai/settings/api'
    }
  }
  $programs = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs'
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
      if ($clone.Plugin -ne $Script:Plugin -and $Script:App -eq 'codex') {
        Write-Host "  $($clone.Plugin) is a team's plugin, which runs in Claude Code for now. Run the guide again and choose it." -ForegroundColor Red
        exit 1
      }
      if ($clone.Plugin -ne $Script:Plugin -and $clone.Base -eq $Script:DevMarketplace) {
        $baseClone = Read-CloneFolder $homes $Script:Plugin $clone.Plugin
        Invoke-CloneStep "Your $($Script:Plugin) clone" $baseClone $Script:Plugin
      }
    }
    $Script:Chosen = New-Plan $clone.Plugin $clone.Source '' $Script:CloneFolder $clone.Base $baseClone $strict
  } else {
    # Codex keeps one marketplace for every folder, so there are no agents' own to choose among.
    $source = if ($Script:PathFromHome -or $sourceGiven -or $Script:App -eq 'codex') {
      [pscustomobject]@{ Plugin = $(if ($Team) { $Team } else { $Script:Plugin }); Source = ''; Repo = $(if ($Repo) { $Repo } else { $Script:MarketplaceRepo }) }
    } else { Read-Market $homes }
    $Script:Chosen = New-Plan $source.Plugin $source.Source $source.Repo '' $source.Source '' $strict
  }

  $newHome = ''
  if ($adding) {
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
      # A folder holding only what the guide's own steps put there, from a run that stopped after them, counts as empty.
      $files = @(Get-ChildItem -Force $newHome -ErrorAction SilentlyContinue | Where-Object { $_.Name -notin '.claude', '.codex', '.state', '.gitignore' })
      if ($files.Count -and (Read-Choice "$newHome already holds files. Set the agent up there anyway?" @("No`tpick another folder", 'Yes, set it up there')) -ne 2) {
        Write-Para 'Pick another folder with -Name or -HomeFolder, then run the guide again.'
        exit 0
      }
    }
  }

  if ($newHome) {
    $Script:NewHome = $newHome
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
    if ((Get-HostOf $target) -eq 'codex') {
      $roots = @(Invoke-CodexSteps $target $roots)
      continue
    }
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
# agentlayer:end
