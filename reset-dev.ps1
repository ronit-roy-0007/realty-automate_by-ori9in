$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

Write-Host "This resets the LOCAL Docker PostgreSQL volume only. It does not touch a remote VPS."
$confirm = Read-Host "Type RESET to wipe local demo data"
if ($confirm -ne "RESET") {
  Write-Host "Aborted."
  exit 0
}

docker compose down
docker volume rm aether-realty-ai_aether_pg 2>$null
docker volume rm workspace_aether_pg 2>$null
Write-Host "Local database volume removed. Run .\setup.ps1 then .\start.ps1 to recreate demo data."
