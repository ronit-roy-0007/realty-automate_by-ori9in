$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

function Assert-Command($Name) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "$Name is not installed or not on PATH."
  }
}

Write-Host "Checking prerequisites..."
Assert-Command node
Assert-Command npm
$nodeVersion = (node -v).TrimStart("v")
if ([version]$nodeVersion.Split("-")[0] -lt [version]"20.0.0") {
  throw "Node.js 20+ is required. Found $nodeVersion"
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw "Docker Desktop is required. Install Docker Desktop, start it, then re-run setup.ps1."
}

docker info | Out-Null
if ($LASTEXITCODE -ne 0) {
  throw "Docker is installed but not running. Start Docker Desktop and retry."
}

if (-not (Test-Path "$Root\.env")) {
  Copy-Item "$Root\.env.example" "$Root\.env"
  Write-Host "Created .env from .env.example. Edit secrets before production use."
}

Write-Host "Installing backend dependencies..."
Push-Location "$Root\backend"
npm install
Pop-Location

Write-Host "Installing frontend dependencies..."
Push-Location "$Root\frontend"
npm install
Pop-Location

Write-Host "Starting PostgreSQL..."
docker compose up -d postgres

$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  docker compose exec -T postgres pg_isready -U postgres -d real_estate_ai | Out-Null
  if ($LASTEXITCODE -eq 0) { $ready = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $ready) { throw "PostgreSQL did not become ready on localhost:5432." }

Write-Host "Applying migrations and seed data..."
Push-Location "$Root\backend"
node src/migrate.js
node src/seed.js
Pop-Location

Write-Host ""
Write-Host "Setup complete."
Write-Host "Next: .\start.ps1"
Write-Host "Dashboard (Vite): http://127.0.0.1:5173"
Write-Host "API:              http://127.0.0.1:3001"
Write-Host "Demo login:       owner@demo.local / ChangeMeNow!23"
