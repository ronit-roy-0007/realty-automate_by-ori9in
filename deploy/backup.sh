#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_DIR="${BACKUP_DIR:-$ROOT/deploy/backups}"
mkdir -p "$OUT_DIR"

DB_NAME="${DATABASE_NAME:-real_estate_ai}"
DB_USER="${DATABASE_USER:-postgres}"
FILE="$OUT_DIR/${DB_NAME}-${STAMP}.sql.gz"

if command -v docker >/dev/null 2>&1 && docker compose -f "$ROOT/docker-compose.prod.yml" ps postgres >/dev/null 2>&1; then
  docker compose -f "$ROOT/docker-compose.prod.yml" exec -T postgres \
    pg_dump -U "$DB_USER" -d "$DB_NAME" --no-owner --format=plain | gzip > "$FILE"
else
  PGPASSWORD="${DATABASE_PASSWORD:-}" pg_dump -h "${DATABASE_HOST:-127.0.0.1}" -p "${DATABASE_PORT:-5432}" \
    -U "$DB_USER" -d "$DB_NAME" --no-owner --format=plain | gzip > "$FILE"
fi

ln -sfn "$(basename "$FILE")" "$OUT_DIR/latest.sql.gz"
echo "Wrote $FILE"

# Keep 14 daily backups
ls -1t "$OUT_DIR"/*.sql.gz 2>/dev/null | tail -n +15 | while read -r old; do
  rm -f "$old"
done
