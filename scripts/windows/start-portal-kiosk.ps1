<#
.SYNOPSIS
  Inicia o Portal Escolar SAEA em modo Kiosk tela cheia no Windows (Edge ou Chrome)
  para mini PCs conectados a telas interativas Horion A.

.EXAMPLE
  .\start-portal-kiosk.ps1 -BaseUrl "https://portal.escola.edu.br" -Unit "sp-norte" -Peer "rj-sul" -KeepAlive
#>

[CmdletBinding()]
param(
  [string]$BaseUrl = "http://localhost:5173",
  [string]$Unit = "sp-norte",
  [string]$Peer = "rj-sul",
  [string]$Channel = "",
  [ValidateSet("mirror", "grid")]
  [string]$Mode = "mirror",
  [ValidateSet("eco", "balanced", "hd")]
  [string]$Quality = "balanced",
  [string]$Camera = "Horion",
  [int]$Rotate = 0,
  [int]$AutoMute = 0,
  [string]$AccessKey = "",
  [ValidateSet("edge", "chrome")]
  [string]$Browser = "edge",
  [switch]$KeepAlive
)

$ErrorActionPreference = "Stop"

function Resolve-BrowserExecutable {
  param([string]$PreferredBrowser)

  $edgeCandidates = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
  )

  $chromeCandidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  )

  $ordered = if ($PreferredBrowser -eq "chrome") {
    $chromeCandidates + $edgeCandidates
  } else {
    $edgeCandidates + $chromeCandidates
  }

  foreach ($candidate in $ordered) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) {
      return $candidate
    }
  }

  throw "Nenhum navegador suportado (Microsoft Edge ou Google Chrome) foi encontrado."
}

function Build-PortalUrl {
  $cleanBase = $BaseUrl.TrimEnd("/")
  $queryPairs = [System.Collections.Generic.List[string]]::new()

  $queryPairs.Add("unit=$([Uri]::EscapeDataString($Unit))")
  $queryPairs.Add("mode=$([Uri]::EscapeDataString($Mode))")
  $queryPairs.Add("quality=$([Uri]::EscapeDataString($Quality))")
  $queryPairs.Add("kiosk=1")

  if ($Mode -eq "mirror" -and -not [string]::IsNullOrWhiteSpace($Peer)) {
    $queryPairs.Add("peer=$([Uri]::EscapeDataString($Peer))")
  }
  if (-not [string]::IsNullOrWhiteSpace($Channel)) {
    $queryPairs.Add("channel=$([Uri]::EscapeDataString($Channel))")
  }
  if (-not [string]::IsNullOrWhiteSpace($Camera)) {
    $queryPairs.Add("camera=$([Uri]::EscapeDataString($Camera))")
  }
  if ($Rotate -gt 0) {
    $queryPairs.Add("rotate=$Rotate")
  }
  if ($AutoMute -gt 0) {
    $queryPairs.Add("autoMute=$AutoMute")
  }
  if (-not [string]::IsNullOrWhiteSpace($AccessKey)) {
    $queryPairs.Add("key=$([Uri]::EscapeDataString($AccessKey))")
  }

  return "$cleanBase/portal?$($queryPairs -join '&')"
}

$browserExe = Resolve-BrowserExecutable -PreferredBrowser $Browser
$isEdge = [System.IO.Path]::GetFileName($browserExe).ToLowerInvariant() -eq "msedge.exe"
$portalUrl = Build-PortalUrl

$profileDir = Join-Path $env:LOCALAPPDATA "SAEA-Portal-Kiosk"
if (-not (Test-Path -LiteralPath $profileDir)) {
  New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
}

$browserArgs = [System.Collections.Generic.List[string]]::new()
$browserArgs.Add("--kiosk")
$browserArgs.Add($portalUrl)

if ($isEdge) {
  $browserArgs.Add("--edge-kiosk-type=fullscreen")
}

$browserArgs.Add("--autoplay-policy=no-user-gesture-required")
$browserArgs.Add("--use-fake-ui-for-media-stream")
$browserArgs.Add("--no-first-run")
$browserArgs.Add("--no-default-browser-check")
$browserArgs.Add("--disable-session-crashed-bubble")
$browserArgs.Add("--disable-infobars")
$browserArgs.Add("--disable-features=TranslateUI")
$browserArgs.Add("--user-data-dir=`"$profileDir`"")

Write-Host "[SAEA Portal] Navegador: $browserExe"
Write-Host "[SAEA Portal] URL: $portalUrl"

if ($KeepAlive) {
  while ($true) {
    $proc = Start-Process -FilePath $browserExe -ArgumentList $browserArgs -PassThru -Wait
    Write-Warning "[SAEA Portal] Navegador encerrado (codigo $($proc.ExitCode)). Reiniciando em 5 segundos..."
    Start-Sleep -Seconds 5
  }
} else {
  Start-Process -FilePath $browserExe -ArgumentList $browserArgs
}
