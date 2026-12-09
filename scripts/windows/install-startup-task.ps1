<#
.SYNOPSIS
  Registra uma tarefa agendada no Windows para iniciar o Portal Escolar SAEA
  automaticamente em tela cheia ao fazer logon no mini PC da Horion A.

.EXAMPLE
  .\install-startup-task.ps1 -BaseUrl "https://portal.escola.edu.br" -Unit "sp-norte" -Peer "rj-sul"
#>

[CmdletBinding()]
param(
  [ValidatePattern('^[a-zA-Z0-9_-]{1,64}$')]
  [string]$TaskName = "SAEA-Portal-Kiosk",
  [ValidatePattern('^https?://[^\s"`$;&|<>]+$')]
  [string]$BaseUrl = "https://seu-portal.pages.dev",
  [ValidatePattern('^[a-zA-Z0-9_-]{1,48}$')]
  [string]$Unit = "sp-norte",
  [ValidatePattern('^[a-zA-Z0-9_-]{0,48}$')]
  [string]$Peer = "rj-sul",
  [ValidatePattern('^[a-zA-Z0-9_-]{0,64}$')]
  [string]$Channel = "",
  [ValidateSet("mirror", "grid")]
  [string]$Mode = "mirror",
  [ValidateSet("eco", "balanced", "hd")]
  [string]$Quality = "balanced",
  [ValidatePattern('^[a-zA-Z0-9 _.-]{0,48}$')]
  [string]$Camera = "Horion",
  [int]$Rotate = 0,
  [int]$AutoMute = 0,
  [ValidatePattern('^[^"`$;&|<>]*$')]
  [string]$AccessKey = "",
  [ValidateSet("edge", "chrome")]
  [string]$Browser = "edge"
)

$ErrorActionPreference = "Stop"

$parsedUrl = [Uri]$BaseUrl
$isLocalHost = $parsedUrl.Host -eq "localhost" -or $parsedUrl.Host -eq "127.0.0.1"
if ($parsedUrl.Scheme -ne "https" -and -not ($isLocalHost -and $parsedUrl.Scheme -eq "http")) {
  throw "BaseUrl insegura ('$BaseUrl'). Use HTTPS para enderecos remotos."
}

if (-not [string]::IsNullOrWhiteSpace($AccessKey)) {
  Write-Warning "[SAEA Portal] -AccessKey fica armazenada nos argumentos da Tarefa Agendada do Windows. Prefira usar o pareamento por dispositivo em '/tela'."
}

$scriptPath = Join-Path $PSScriptRoot "start-portal-kiosk.ps1"
if (-not (Test-Path -LiteralPath $scriptPath)) {
  throw "Arquivo nao encontrado: $scriptPath"
}

$psArgs = @(
  "-NoProfile",
  "-ExecutionPolicy", "Bypass",
  "-WindowStyle", "Hidden",
  "-File", "`"$scriptPath`"",
  "-BaseUrl", "`"$BaseUrl`"",
  "-Unit", "`"$Unit`"",
  "-Peer", "`"$Peer`"",
  "-Mode", $Mode,
  "-Quality", $Quality,
  "-Camera", "`"$Camera`"",
  "-Rotate", $Rotate,
  "-AutoMute", $AutoMute,
  "-Browser", $Browser,
  "-KeepAlive"
)

if (-not [string]::IsNullOrWhiteSpace($Channel)) {
  $psArgs += @("-Channel", "`"$Channel`"")
}
if (-not [string]::IsNullOrWhiteSpace($AccessKey)) {
  $psArgs += @("-AccessKey", "`"$AccessKey`"")
}

$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument ($psArgs -join " ")
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -ExecutionTimeLimit (New-TimeSpan -Days 0) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $action `
  -Trigger $trigger `
  -Settings $settings `
  -Description "Inicia o Portal Escolar SAEA em modo Kiosk tela cheia para tela Horion A." `
  -Force | Out-Null

Write-Host "[SAEA Portal] Tarefa '$TaskName' instalada para iniciar automaticamente no logon."
Write-Host "Para testar agora: Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "Para remover depois: Unregister-ScheduledTask -TaskName '$TaskName' -Confirm:`$false"
