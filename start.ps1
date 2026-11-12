$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

function Import-DotEnv($Path) {
  if (-not (Test-Path $Path)) { return }
  Get-Content $Path | ForEach-Object {
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#") -or -not $line.Contains("=")) { return }
    $idx = $line.IndexOf("=")
    $key = $line.Substring(0, $idx).Trim()
    $value = $line.Substring($idx + 1).Trim()
    if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    if (-not [string]::IsNullOrEmpty($key) -and -not (Test-Path "Env:$key")) {
      Set-Item -Path "Env:$key" -Value $value
    }
  }
}

Import-DotEnv "$Root\.env"

$env:DATABASE_HOST = if ($env:DATABASE_HOST) { $env:DATABASE_HOST } else { "127.0.0.1" }
$env:DATABASE_PORT = if ($env:DATABASE_PORT) { $env:DATABASE_PORT } else { "5432" }
$env:DATABASE_NAME = if ($env:DATABASE_NAME) { $env:DATABASE_NAME } else { "real_estate_ai" }
$env:DATABASE_USER = if ($env:DATABASE_USER) { $env:DATABASE_USER } else { "postgres" }
$env:DATABASE_PASSWORD = if ($env:DATABASE_PASSWORD) { $env:DATABASE_PASSWORD } else { "postgres" }
$env:DEFAULT_TENANT_ID = if ($env:DEFAULT_TENANT_ID) { $env:DEFAULT_TENANT_ID } else { "00000000-0000-4000-8000-000000000001" }
$env:APP_ENCRYPTION_KEY = if ($env:APP_ENCRYPTION_KEY) { $env:APP_ENCRYPTION_KEY } else { "dev-only-change-me-32-bytes-key!!" }
$env:PORT = if ($env:PORT) { $env:PORT } else { "3001" }
$env:BOOTSTRAP_ADMIN_EMAIL = if ($env:BOOTSTRAP_ADMIN_EMAIL) { $env:BOOTSTRAP_ADMIN_EMAIL } else { "owner@demo.local" }
$env:BOOTSTRAP_ADMIN_PASSWORD = if ($env:BOOTSTRAP_ADMIN_PASSWORD) { $env:BOOTSTRAP_ADMIN_PASSWORD } else { "ChangeMeNow!23" }
$env:BOOTSTRAP_API_KEY = if ($env:BOOTSTRAP_API_KEY) { $env:BOOTSTRAP_API_KEY } else { "rea_demo_local_ingest_key" }
if (-not $env:DEMO_MODE) { $env:DEMO_MODE = "true" }
if (-not $env:CORS_ORIGIN) { $env:CORS_ORIGIN = "http://localhost:5173" }

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw "Docker Desktop is required. Run .\setup.ps1 first."
}

Write-Host "Starting PostgreSQL..."
docker compose up -d postgres
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  docker compose exec -T postgres pg_isready -U postgres -d real_estate_ai | Out-Null
  if ($LASTEXITCODE -eq 0) { $ready = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $ready) { throw "PostgreSQL is not ready. Is Docker Desktop running?" }

if (-not (Test-Path "$Root\backend\node_modules")) {
  Push-Location "$Root\backend"
  npm install
  Pop-Location
}
if (-not (Test-Path "$Root\frontend\node_modules")) {
  Push-Location "$Root\frontend"
  npm install
  Pop-Location
}

Write-Host "Migrating and seeding..."
Push-Location "$Root\backend"
node src/migrate.js
node src/seed.js
Pop-Location

Write-Host ""
Write-Host "API:        http://127.0.0.1:3001"
Write-Host "Dashboard:  http://127.0.0.1:5173"
Write-Host "Health:     http://127.0.0.1:3001/health"
Write-Host "Demo login: owner@demo.local / ChangeMeNow!23"
Write-Host "Ingest key: $($env:BOOTSTRAP_API_KEY)"
Write-Host ""
Write-Host "Starting API and Vite. Press Ctrl+C to stop both."

$api = Start-Process -FilePath "node" -ArgumentList "src/index.js" -WorkingDirectory "$Root\backend" -PassThru -NoNewWindow
$vite = Start-Process -FilePath "npm" -ArgumentList "run","dev","--","--host","127.0.0.1","--port","5173" -WorkingDirectory "$Root\frontend" -PassThru -NoNewWindow

try {
  Wait-Process -Id $api.Id, $vite.Id
} finally {
  if (-not $api.HasExited) { Stop-Process -Id $api.Id -Force -ErrorAction SilentlyContinue }
  if (-not $vite.HasExited) { Stop-Process -Id $vite.Id -Force -ErrorAction SilentlyContinue }
}
