$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

Get-NetTCPConnection -LocalPort 3001,5173 -ErrorAction SilentlyContinue |
  Select-Object -ExpandProperty OwningProcess -Unique |
  ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }

Get-Process node -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -like "*node*" } |
  ForEach-Object {
    try {
      $cmd = (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.Id)").CommandLine
      if ($cmd -match "src/index.js" -or $cmd -match "vite") {
        Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
      }
    } catch { }
  }

docker compose stop postgres | Out-Null
Write-Host "Stopped local API/Vite processes and paused PostgreSQL. Data volume is kept."
Write-Host "To also stop the database container: docker compose stop"
