$Port = 3001
$conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if (-not $conns) {
  Write-Host "FLOW HRIS is not running on port $Port."
  exit 0
}
foreach ($c in $conns) {
  Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
  Write-Host "Stopped FLOW HRIS server (PID $($c.OwningProcess))."
}
