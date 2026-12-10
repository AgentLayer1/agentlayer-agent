# How the Windows guide looks: colors, the banner, panels, lines and boxes.
# Loaded by ../windows.ps1.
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
# agentlayer:end
