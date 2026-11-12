#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"

if [ -f "$ROOT/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  . "$ROOT/.env"
  set +a
fi

export DATABASE_HOST="${DATABASE_HOST:-127.0.0.1}"
export DATABASE_PORT="${DATABASE_PORT:-5432}"
export DATABASE_NAME="${DATABASE_NAME:-real_estate_ai}"
export DATABASE_USER="${DATABASE_USER:-postgres}"
export DATABASE_PASSWORD="${DATABASE_PASSWORD:-postgres}"
export DEFAULT_TENANT_ID="${DEFAULT_TENANT_ID:-00000000-0000-4000-8000-000000000001}"
export APP_ENCRYPTION_KEY="${APP_ENCRYPTION_KEY:-dev-only-change-me-32-bytes-key!!}"
export PORT="${PORT:-3001}"
export BOOTSTRAP_ADMIN_EMAIL="${BOOTSTRAP_ADMIN_EMAIL:-owner@demo.local}"
export BOOTSTRAP_ADMIN_PASSWORD="${BOOTSTRAP_ADMIN_PASSWORD:-ChangeMeNow!23}"
export BOOTSTRAP_API_KEY="${BOOTSTRAP_API_KEY:-rea_demo_local_ingest_key}"
export DEMO_MODE="${DEMO_MODE:-true}"

if command -v docker >/dev/null 2>&1; then
  docker compose up -d postgres || true
fi

if command -v pg_isready >/dev/null 2>&1; then
  if ! pg_isready -h "$DATABASE_HOST" -p "$DATABASE_PORT" >/dev/null 2>&1; then
    pg_ctlcluster 15 main start || true
  fi
fi

cd "$ROOT/backend"
if [ ! -d node_modules ] && command -v npm >/dev/null 2>&1; then
  npm install --omit=dev
fi
node src/migrate.js
if [ "${SEED_ON_START:-true}" = "true" ] && [ "${NODE_ENV:-development}" != "production" ]; then
  node src/seed.js
fi
echo "API http://127.0.0.1:${PORT}"
echo "Demo login ${BOOTSTRAP_ADMIN_EMAIL}"
node src/index.js
