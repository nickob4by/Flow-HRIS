$ErrorActionPreference = 'Stop'
$ScriptDir = $PSScriptRoot
$AppDir = Split-Path -Parent $ScriptDir

Write-Host ""
Write-Host "=== FLOW HRIS Updater ===" -ForegroundColor Cyan
Write-Host "Your database (data/hris.db) and backups/ will NOT be touched." -ForegroundColor DarkGray

Push-Location $AppDir
try {
  # 1. Stop running server before pulling & rebuilding
  Write-Host "[1/5] Stopping background FLOW HRIS server..." -ForegroundColor Cyan
  & (Join-Path $ScriptDir 'stop-flow-hris.ps1')
  Start-Sleep -Milliseconds 300

  # 2. Pull latest code from GitHub
  Write-Host "[2/5] Pulling latest updates from GitHub..." -ForegroundColor Cyan
  & git pull --ff-only
  if ($LASTEXITCODE -ne 0) { throw "git pull failed. Resolve local changes and retry." }

  # 3. Sync dependencies
  Write-Host "[3/5] Syncing dependencies..." -ForegroundColor Cyan
  if (Test-Path (Join-Path $AppDir 'package-lock.json')) {
    & npm ci
  } else {
    & npm install
  }
  if ($LASTEXITCODE -ne 0) { throw "npm ci failed." }

  # 4. Rebuild frontend + server
  Write-Host "[4/5] Rebuilding FLOW HRIS..." -ForegroundColor Cyan
  & npm run build
  if ($LASTEXITCODE -ne 0) { throw "npm run build failed." }

  # 5. Restart background server
  Write-Host "[5/5] Restarting FLOW HRIS server..." -ForegroundColor Cyan
  & (Join-Path $ScriptDir 'start-flow-hris.ps1') -ServerOnly

  Write-Host ""
  Write-Host "FLOW HRIS updated and running on http://localhost:3001" -ForegroundColor Green
} finally {
  Pop-Location
}
