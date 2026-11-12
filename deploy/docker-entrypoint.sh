#!/usr/bin/env bash
set -euo pipefail

cd /app/backend

node src/migrate.js

if [ "${NODE_ENV:-}" = "production" ]; then
  if [ "${SEED_ON_START:-}" = "true" ] || [ "${SEED_DEMO:-}" = "true" ]; then
    echo "Refusing to seed on production container start." >&2
    exit 1
  fi
elif [ "${SEED_ON_START:-false}" = "true" ]; then
  node src/seed.js
fi

exec node src/index.js
