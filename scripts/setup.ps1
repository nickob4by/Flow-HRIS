param(
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'
$ScriptDir = $PSScriptRoot
$AppDir = Split-Path -Parent $ScriptDir

Write-Host ""
Write-Host "=== FLOW HRIS One-Click Installer ===" -ForegroundColor Cyan

# 1. Verify Node.js >= 22.5 (required for built-in node:sqlite)
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host "ERROR: Node.js is not installed." -ForegroundColor Red
  Write-Host "Please install Node.js 22 LTS from https://nodejs.org/ and re-run setup.ps1."
  exit 1
}

$nodeVersionRaw = (& node -v).Trim()
$major = [int]($nodeVersionRaw.TrimStart('v').Split('.')[0])
if ($major -lt 22) {
  Write-Host "ERROR: Node.js $nodeVersionRaw detected. FLOW HRIS requires Node.js 22 or newer (for node:sqlite)." -ForegroundColor Red
  Write-Host "Please upgrade Node.js from https://nodejs.org/ and re-run setup.ps1."
  exit 1
}
Write-Host "[1/5] Node.js $nodeVersionRaw OK" -ForegroundColor Green

Push-Location $AppDir
try {
  # 2. Install dependencies
  Write-Host "[2/5] Installing dependencies..." -ForegroundColor Cyan
  if (Test-Path (Join-Path $AppDir 'package-lock.json')) {
    & npm ci
  } else {
    & npm install
  }
  if ($LASTEXITCODE -ne 0) { throw "npm install failed." }

  # 3. Build frontend + server bundle
  Write-Host "[3/5] Building FLOW HRIS..." -ForegroundColor Cyan
  & npm run build
  if ($LASTEXITCODE -ne 0) { throw "npm run build failed." }

  # 4. Install Desktop shortcut, Startup auto-start, and LAN Firewall rule
  Write-Host "[4/5] Creating Desktop & Startup shortcuts..." -ForegroundColor Cyan
  & (Join-Path $ScriptDir 'install-local-app.ps1')

  # 5. Restart server with the freshly built bundle
  Write-Host "[5/5] Starting FLOW HRIS server..." -ForegroundColor Cyan
  & (Join-Path $ScriptDir 'stop-flow-hris.ps1') | Out-Null
  Start-Sleep -Milliseconds 300

  if ($NoLaunch) {
    & (Join-Path $ScriptDir 'start-flow-hris.ps1') -ServerOnly
  } else {
    & (Join-Path $ScriptDir 'start-flow-hris.ps1')
  }

  Write-Host ""
  Write-Host "FLOW HRIS installed and running on http://localhost:3001" -ForegroundColor Green
  Write-Host "Default Admin Login: admin / admin123 (change it in Settings -> Admin Password)" -ForegroundColor Yellow
  Write-Host "When ready to go live, click Settings -> Reset Demo Data to clear sample records." -ForegroundColor Yellow
} finally {
  Pop-Location
}
