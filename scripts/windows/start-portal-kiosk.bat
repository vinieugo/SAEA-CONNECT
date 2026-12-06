@echo off
setlocal

REM ============================================================================
REM Portal Escolar SAEA — Atalho de Inicializacao Kiosk (Windows + Horion A)
REM Edite os valores abaixo conforme a unidade escolar e coloque um atalho
REM deste arquivo na pasta shell:startup do Windows.
REM ============================================================================

set "BASE_URL=https://seu-portal.pages.dev"
set "UNIT=sp-norte"
set "PEER=rj-sul"
set "CHANNEL="
set "MODE=mirror"
set "QUALITY=balanced"
set "CAMERA=Horion"
set "ROTATE=0"
set "AUTOMUTE=0"
set "ACTIVE_HOURS="
set "DAILY_RESTART_HOUR=-1"
set "ACCESS_KEY="
set "BROWSER=edge"

powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0start-portal-kiosk.ps1" ^
  -BaseUrl "%BASE_URL%" ^
  -Unit "%UNIT%" ^
  -Peer "%PEER%" ^
  -Channel "%CHANNEL%" ^
  -Mode "%MODE%" ^
  -Quality "%QUALITY%" ^
  -Camera "%CAMERA%" ^
  -Rotate %ROTATE% ^
  -AutoMute %AUTOMUTE% ^
  -ActiveHours "%ACTIVE_HOURS%" ^
  -DailyRestartHour %DAILY_RESTART_HOUR% ^
  -AccessKey "%ACCESS_KEY%" ^
  -Browser "%BROWSER%" ^
  -KeepAlive

endlocal
