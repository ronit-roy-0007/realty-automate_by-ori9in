#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FILE="${1:-$ROOT/deploy/backups/latest.sql.gz}"
DB_NAME="${DATABASE_NAME:-real_estate_ai}"
DB_USER="${DATABASE_USER:-postgres}"

if [ ! -f "$FILE" ]; then
  echo "Backup not found: $FILE" >&2
  exit 1
fi

echo "Restoring $FILE into $DB_NAME"
if command -v docker >/dev/null 2>&1 && docker compose -f "$ROOT/docker-compose.prod.yml" ps postgres >/dev/null 2>&1; then
  gunzip -c "$FILE" | docker compose -f "$ROOT/docker-compose.prod.yml" exec -T postgres \
    psql -U "$DB_USER" -d "$DB_NAME"
else
  PGPASSWORD="${DATABASE_PASSWORD:-}" gunzip -c "$FILE" | psql -h "${DATABASE_HOST:-127.0.0.1}" \
    -p "${DATABASE_PORT:-5432}" -U "$DB_USER" -d "$DB_NAME"
fi

echo "Restore complete. Restart the API: docker compose -f docker-compose.prod.yml restart api"
