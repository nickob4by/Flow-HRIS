param(
  [switch]$ServerOnly
)

$ErrorActionPreference = 'SilentlyContinue'
$AppDir = Split-Path -Parent $PSScriptRoot
$Port = 3001
$HealthUrl = "http://localhost:$Port/api/kiosk/employees"
$AppUrl = "http://localhost:$Port"

function Test-ServerReady {
  try {
    $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 2
    return ($resp.StatusCode -eq 200)
  } catch {
    return $false
  }
}

# Build production bundle once if dist/ is missing
if (-not (Test-Path (Join-Path $AppDir 'dist\index.html'))) {
  Push-Location $AppDir
  npm run build | Out-Null
  Pop-Location
}

# Start pre-compiled production Node server silently in the background if not already running
if (-not (Test-ServerReady)) {
  $compiledServer = Join-Path $AppDir 'dist-server\index.mjs'
  if (Test-Path $compiledServer) {
    Start-Process -FilePath 'node' `
      -ArgumentList "`"$compiledServer`"" `
      -WorkingDirectory $AppDir `
      -WindowStyle Hidden
  } else {
    $tsxCli = Join-Path $AppDir 'node_modules\tsx\dist\cli.mjs'
    $serverEntry = Join-Path $AppDir 'server\index.ts'
    Start-Process -FilePath 'node' `
      -ArgumentList "`"$tsxCli`" `"$serverEntry`"" `
      -WorkingDirectory $AppDir `
      -WindowStyle Hidden
  }

  for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 100
    if (Test-ServerReady) { break }
  }
}

if ($ServerOnly) { exit 0 }

# Launch in a clean frameless app window (Edge or Chrome --app mode)
$browsers = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LocalAppData\Google\Chrome\Application\chrome.exe"
)

$browserExe = $browsers | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($browserExe) {
  Start-Process -FilePath $browserExe -ArgumentList "--app=$AppUrl"
} else {
  Start-Process $AppUrl
}
