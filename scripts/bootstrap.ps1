# FLOW HRIS — Zero-Prerequisite Windows Bootstrapper
# Usage (PowerShell as Administrator):
#   irm https://raw.githubusercontent.com/nickob4by/Flow-HRIS/main/scripts/bootstrap.ps1 | iex

$ErrorActionPreference = 'Stop'
$RepoUrl = 'https://github.com/nickob4by/Flow-HRIS.git'
$InstallDir = 'C:\Flow-HRIS'

function Refresh-SessionPath {
  $machine = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [System.Environment]::GetEnvironmentVariable('Path', 'User')
  $extra = @(
    "$env:ProgramFiles\nodejs",
    "$env:ProgramFiles\Git\cmd",
    "${env:ProgramFiles(x86)}\Git\cmd"
  ) | Where-Object { Test-Path $_ }
  $env:Path = (@($machine, $user) + $extra | Where-Object { $_ }) -join ';'
}

function Ensure-Winget {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Write-Host ""
    Write-Host "ERROR: Windows Package Manager (winget) is not available on this PC." -ForegroundColor Red
    Write-Host "Please install Node.js 22 LTS (https://nodejs.org/) and Git (https://git-scm.com/) manually, then re-run."
    exit 1
  }
}

Write-Host ""
Write-Host "=== FLOW HRIS Zero-Prerequisite Bootstrapper ===" -ForegroundColor Cyan

Refresh-SessionPath

# 1. Ensure Git is installed
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Ensure-Winget
  Write-Host "[1/4] Installing Git via winget..." -ForegroundColor Cyan
  & winget install Git.Git --silent --accept-package-agreements --accept-source-agreements
  Refresh-SessionPath
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw "Git installed, but was not found on PATH. Close and reopen PowerShell, then re-run this command."
  }
} else {
  Write-Host "[1/4] Git already installed ($(& git --version))" -ForegroundColor Green
}

# 2. Ensure Node.js 22+ is installed
$needNode = $true
if (Get-Command node -ErrorAction SilentlyContinue) {
  $nodeVer = (& node -v).Trim()
  $major = [int]($nodeVer.TrimStart('v').Split('.')[0])
  if ($major -ge 22) {
    $needNode = $false
    Write-Host "[2/4] Node.js $nodeVer already installed" -ForegroundColor Green
  } else {
    Write-Host "[2/4] Node.js $nodeVer is older than v22 — upgrading to Node.js LTS via winget..." -ForegroundColor Yellow
  }
} else {
  Write-Host "[2/4] Installing Node.js LTS via winget..." -ForegroundColor Cyan
}

if ($needNode) {
  Ensure-Winget
  & winget install OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
  Refresh-SessionPath
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js installed, but was not found on PATH. Close and reopen PowerShell, then re-run this command."
  }
}

# 3. Clone or update repository
if (Test-Path (Join-Path $InstallDir '.git')) {
  Write-Host "[3/4] Existing installation found at $InstallDir — pulling latest..." -ForegroundColor Cyan
  Push-Location $InstallDir
  try {
    & git pull --ff-only
  } finally {
    Pop-Location
  }
} elseif (Test-Path $InstallDir) {
  throw "$InstallDir already exists and is not a Git repository. Please move or remove it first."
} else {
  Write-Host "[3/4] Cloning FLOW HRIS to $InstallDir..." -ForegroundColor Cyan
  & git clone $RepoUrl $InstallDir
  if ($LASTEXITCODE -ne 0) { throw "git clone failed." }
}

# 4. Run 1-click setup (npm ci, build, Desktop/Startup shortcuts, firewall, launch)
Write-Host "[4/4] Running FLOW HRIS installer..." -ForegroundColor Cyan
& powershell -ExecutionPolicy Bypass -File (Join-Path $InstallDir 'scripts\setup.ps1')
