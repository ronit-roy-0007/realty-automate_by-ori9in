$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if (Test-Path "$Root\.env") {
  Get-Content "$Root\.env" | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#") -or -not $line.Contains("=")) { return }
    $idx = $line.IndexOf("=")
    $key = $line.Substring(0, $idx).Trim()
    $value = $line.Substring($idx + 1).Trim()
    if (-not (Test-Path "Env:$key")) { Set-Item -Path "Env:$key" -Value $value }
  }
}

Write-Host "Unit and contract tests..."
npm test
if ($LASTEXITCODE -ne 0) { throw "npm test failed" }

Write-Host "Frontend typecheck..."
Push-Location "$Root\frontend"
npx tsc --noEmit
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "TypeScript check failed" }
Pop-Location

$health = $null
try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:3001/health" -TimeoutSec 3 } catch { }
if ($health -and $health.ok) {
  Write-Host "API is up. Running integration tests..."
  $env:API_BASE = "http://127.0.0.1:3001"
  if (-not $env:BOOTSTRAP_API_KEY) { $env:BOOTSTRAP_API_KEY = "rea_demo_local_ingest_key" }
  npm run test:integration
  if ($LASTEXITCODE -ne 0) { throw "Integration tests failed" }
} else {
  Write-Host "API is not running on :3001. Skipping integration tests."
  Write-Host "Start with .\start.ps1 then re-run .\test.ps1 for end-to-end checks."
}

Write-Host "Tests finished."
