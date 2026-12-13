# Versions, tools and PATH, read-only.
# Loaded by ../windows.ps1.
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

# Done once an agent here already holds a key: the account exists. A new one's key goes in during setup.
function Test-PerplexityKey([string[]]$Homes) {
  foreach ($folder in $Homes) {
    $secrets = Join-Path $folder '.state' 'secrets' '.env'
    if ((Test-Path $secrets) -and (Select-String -Path $secrets -Pattern '^PERPLEXITY_API_KEY=.+' -Quiet)) {
      $Script:Detail = "a key in $(Split-Path $folder -Leaf)"
      return $true
    }
  }
  $Script:Detail = 'the key goes in during setup'
  return $false
}
# agentlayer:end
