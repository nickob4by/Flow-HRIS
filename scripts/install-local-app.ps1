$ErrorActionPreference = 'Stop'
$ScriptDir = $PSScriptRoot
$AppDir = Split-Path -Parent $ScriptDir
$VbsLauncher = Join-Path $ScriptDir 'launch-flow-hris.vbs'

$WshShell = New-Object -ComObject WScript.Shell

# 1. Desktop shortcut (opens frameless FLOW HRIS app window)
$DesktopPath = [Environment]::GetFolderPath('Desktop')
$DesktopShortcut = $WshShell.CreateShortcut((Join-Path $DesktopPath 'FLOW HRIS.lnk'))
$DesktopShortcut.TargetPath = 'wscript.exe'
$DesktopShortcut.Arguments = "`"$VbsLauncher`""
$DesktopShortcut.WorkingDirectory = $AppDir
$DesktopShortcut.Description = 'Launch FLOW HRIS Time Kiosk & Payroll'
$IconFile = Join-Path $AppDir 'public\flow-hris.ico'
$DesktopShortcut.IconLocation = if (Test-Path $IconFile) { "$IconFile,0" } else { 'shell32.dll,265' }
$DesktopShortcut.Save()

# 2. Windows Startup shortcut (starts FLOW HRIS server silently on Windows login)
$StartupPath = [Environment]::GetFolderPath('Startup')
$StartupShortcut = $WshShell.CreateShortcut((Join-Path $StartupPath 'FLOW HRIS Server.lnk'))
$StartupShortcut.TargetPath = 'wscript.exe'
$StartupShortcut.Arguments = "`"$VbsLauncher`" -ServerOnly"
$StartupShortcut.WorkingDirectory = $AppDir
$StartupShortcut.Description = 'Auto-start FLOW HRIS local server at Windows login'
$StartupShortcut.Save()

Write-Host "Created Desktop shortcut: $(Join-Path $DesktopPath 'FLOW HRIS.lnk')"
Write-Host "Created Startup auto-start: $(Join-Path $StartupPath 'FLOW HRIS Server.lnk')"

# 3. Try adding Windows Firewall rule for Office Wi-Fi (port 3001)
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)
if ($isAdmin) {
  $existingRule = Get-NetFirewallRule -DisplayName 'FLOW HRIS Local Webapp (Port 3001)' -ErrorAction SilentlyContinue
  if (-not $existingRule) {
    New-NetFirewallRule -DisplayName 'FLOW HRIS Local Webapp (Port 3001)' `
      -Direction Inbound -Protocol TCP -LocalPort 3001 -Action Allow -Profile Private | Out-Null
    Write-Host "Added Windows Firewall rule for Office Wi-Fi (TCP 3001)."
  } else {
    Write-Host "Windows Firewall rule for TCP 3001 already exists."
  }
} else {
  Write-Host "Note: To allow other devices on Office Wi-Fi, run this once in an Administrator PowerShell:"
  Write-Host "  New-NetFirewallRule -DisplayName 'FLOW HRIS Local Webapp (Port 3001)' -Direction Inbound -Protocol TCP -LocalPort 3001 -Action Allow -Profile Private"
}
