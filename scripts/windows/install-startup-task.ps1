<#
.SYNOPSIS
  Registra uma tarefa agendada no Windows para iniciar o Portal Escolar SAEA
  automaticamente em tela cheia ao fazer logon no mini PC da Horion A.

.EXAMPLE
  .\install-startup-task.ps1 -BaseUrl "https://portal.escola.edu.br" -Unit "sp-norte" -Peer "rj-sul"
#>

[CmdletBinding()]
param(
  [string]$TaskName = "SAEA-Portal-Kiosk",
  [string]$BaseUrl = "https://seu-portal.pages.dev",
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
  [string]$Browser = "edge"
)

$ErrorActionPreference = "Stop"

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
