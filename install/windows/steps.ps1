# The step runner: a check, a card that shows what to do, and the keys that wait on it.
# Loaded by ../windows.ps1.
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
# agentlayer:end
