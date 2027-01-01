# The Windows setup guide, started by install.ps1 in PowerShell 7. It checks each step and shows what
# to do; the user runs every command. Rerunning it is always safe: finished steps are ticked and skipped.
# Dot-sourcing it loads the functions without running the guide, which is how its tests drive it.
# -Repo names a marketplace other than AgentLayer's (and implies -Marketplace); -Team the plugin to install from it.
# -Uninstall lists everything AgentLayer put on this PC, then walks through removing it (with -List, only the list).
# -App claude or codex names what runs a new agent without asking.
# -Packs media, search, media,search or none gets those packs' tools ready without asking.
param(
  [string]$Name = '',
  [string]$App = '',
  [string]$Packs = '',
  [string]$HomeFolder = '',
  [switch]$Marketplace,
  [string]$Repo = '',
  [string]$Team = '',
  [switch]$Dev,
  [string]$Clone = '',
  [switch]$Prereqs,
  [switch]$Check,
  [switch]$List,
  [switch]$Uninstall
)

$Script:MinBun = '1.4.4'
$Script:MinClaude = '2.1.354'
$Script:MinCodex = '0.175.0'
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
# The packs whose tools this PC gets ready, comma-separated, or none; settled once from -Packs or the questions.
$Script:Packs = ''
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

# The parts live in windows/, loaded in this order; install.ps1 downloads the same list. Where they are and how this
# file was started are read first, so nothing a part sets while it loads can change either.
$Script:GuideModules = @('look', 'tools', 'keys', 'steps', 'homes', 'codex', 'plugin', 'run', 'agents', 'remove')
$guideParts = Join-Path $PSScriptRoot 'windows'
$dotSourced = $MyInvocation.InvocationName -eq '.'
foreach ($module in $Script:GuideModules) { . (Join-Path $guideParts "$module.ps1") }

if (-not $dotSourced) { Invoke-Guide }
# agentlayer:end
