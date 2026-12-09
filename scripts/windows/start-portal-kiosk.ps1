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
  [string]$ActiveHours = "",
  [string]$AccessKey = "",
  [ValidateSet("edge", "chrome")]
  [string]$Browser = "edge",
  [int]$DailyRestartHour = -1,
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
  if (-not [string]::IsNullOrWhiteSpace($ActiveHours)) {
    $queryPairs.Add("activeHours=$([Uri]::EscapeDataString($ActiveHours))")
  }
  if (-not [string]::IsNullOrWhiteSpace($AccessKey)) {
    $queryPairs.Add("key=$([Uri]::EscapeDataString($AccessKey))")
  }

  return "$cleanBase/portal?$($queryPairs -join '&')"
}

function Write-KioskLog {
  param(
    [string]$LogFile,
    [string]$Message
  )
  try {
    if (Test-Path -LiteralPath $LogFile) {
      $info = Get-Item -LiteralPath $LogFile
      if ($info.Length -gt 2MB) {
        Remove-Item -LiteralPath $LogFile -Force
      }
    }
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $Message"
    Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
  } catch {
    # Ignore log write errors
  }
}

function Assert-SafeBaseUrl {
  param([string]$Url)
  $parsed = [Uri]$Url
  $isLocalHost = $parsed.Host -eq "localhost" -or $parsed.Host -eq "127.0.0.1"
  if ($parsed.Scheme -ne "https" -and -not ($isLocalHost -and $parsed.Scheme -eq "http")) {
    throw "BaseUrl insegura ('$Url'). Use HTTPS para enderecos remotos (HTTP permitido apenas em localhost/127.0.0.1)."
  }
}

Assert-SafeBaseUrl -Url $BaseUrl

if (-not [string]::IsNullOrWhiteSpace($AccessKey)) {
  Write-Warning "[SAEA Portal] -AccessKey via linha de comando expoe a chave na URL/processo local. Prefira usar a URL fixa '/tela' com pareamento por dispositivo."
}

$browserExe = Resolve-BrowserExecutable -PreferredBrowser $Browser
$isEdge = [System.IO.Path]::GetFileName($browserExe).ToLowerInvariant() -eq "msedge.exe"
$portalUrl = Build-PortalUrl
$safeLogUrl = $portalUrl -replace '([?&]key=)[^&]*', '$1[REDACTED]'

$profileDir = Join-Path $env:LOCALAPPDATA "SAEA-Portal-Kiosk"
if (-not (Test-Path -LiteralPath $profileDir)) {
  New-Item -ItemType Directory -Path $profileDir -Force | Out-Null
}
$logFile = Join-Path $profileDir "kiosk.log"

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
$browserArgs.Add("--disable-extensions")
$browserArgs.Add("--disable-sync")
$browserArgs.Add("--no-experiments")
$browserArgs.Add("--disable-component-extensions-with-background-pages")
$browserArgs.Add("--disable-background-timer-throttling")
$browserArgs.Add("--disable-renderer-backgrounding")
$browserArgs.Add("--disable-features=TranslateUI,CalculateNativeWinOcclusion")
$browserArgs.Add("--user-data-dir=`"$profileDir`"")

Write-Host "[SAEA Portal] Navegador: $browserExe"
Write-Host "[SAEA Portal] URL: $safeLogUrl"
Write-KioskLog -LogFile $logFile -Message "[START] Browser=$browserExe Unit=$Unit Mode=$Mode Quality=$Quality"

$lastDailyRestartDate = ""

if ($KeepAlive) {
  while ($true) {
    $proc = Start-Process -FilePath $browserExe -ArgumentList $browserArgs -PassThru

    while (-not $proc.HasExited) {
      $exited = $proc.WaitForExit(30000)
      if ($exited) {
        break
      }

      if ($DailyRestartHour -ge 0 -and $DailyRestartHour -le 23) {
        $now = Get-Date
        $todayKey = $now.ToString("yyyy-MM-dd")
        if ($now.Hour -eq $DailyRestartHour -and $lastDailyRestartDate -ne $todayKey) {
          $lastDailyRestartDate = $todayKey
          Write-KioskLog -LogFile $logFile -Message "[DAILY_RESTART] Reinicio preventivo programado (hora $DailyRestartHour)."
          try {
            $proc.CloseMainWindow() | Out-Null
            if (-not $proc.WaitForExit(5000)) {
              $proc.Kill()
            }
          } catch {
            # Ignore process stop errors
          }
          break
        }
      }
    }

    $exitCode = if ($proc.HasExited) { $proc.ExitCode } else { 0 }
    Write-Warning "[SAEA Portal] Navegador encerrado (codigo $exitCode). Reiniciando em 5 segundos..."
    Write-KioskLog -LogFile $logFile -Message "[EXIT] Code=$exitCode; reiniciando em 5s."
    Start-Sleep -Seconds 5
  }
} else {
  Start-Process -FilePath $browserExe -ArgumentList $browserArgs
}
