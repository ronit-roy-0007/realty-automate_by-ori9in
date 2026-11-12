# Oracle Cloud VPS deployment

This is an independent installation for one real-estate client. Do not share the database, Gemini key, Twilio/Meta account, or Google Calendar with another client.

This package does **not** deploy automatically. Copy files, fill secrets, then start Compose yourself.

## Architecture

```mermaid
flowchart LR
  Site[Website] --> NGINX[Nginx HTTPS]
  Voice[Twilio voice] --> NGINX
  WA[WhatsApp] --> NGINX
  NGINX --> API[Aether Realty API]
  API --> PG[(PostgreSQL private)]
  API --> Gemini[Gemini]
  API --> Twilio[Twilio or Meta]
  Dash[React dashboard] --> NGINX
```

n8n is optional and is not started by `docker-compose.prod.yml`.

## Hardware

Oracle Cloud Always Free is enough for a single agency if you pick:

- Ubuntu 24.04
- Ampere A1 ARM64 (or AMD x86_64 if ARM quota is gone)
- 2 OCPU / 12 GB RAM when available; 1 OCPU / 6 GB also works
- 50 GB boot volume plus a block volume for PostgreSQL if you want snapshots

ARM64 notes:

- `node:20-bookworm-slim`, `postgres:15`, and `nginx:1.27-alpine` publish ARM64 images.
- Native modules are compiled at image build time. Build on the VPS, do not copy an amd64 image.

## 1. Server bootstrap

SSH to the VPS, then:

```bash
sudo bash deploy/vps-setup.sh
sudo mkdir -p /opt/aether-realty
sudo rsync -a --exclude node_modules --exclude .git ./ /opt/aether-realty/
cd /opt/aether-realty
cp .env.example .env
nano .env
```

Required production values:

- `NODE_ENV=production`
- `DEMO_MODE=false`
- unique `DATABASE_PASSWORD`
- unique `APP_ENCRYPTION_KEY`
- unique `BOOTSTRAP_ADMIN_PASSWORD`
- `CORS_ORIGIN=https://crm.yourdomain.com`
- `REQUIRE_WEBHOOK_SIGNATURES=true` before public webhooks

Oracle security list / NSG: allow 22, 80, 443 only. Do not open 5432 or 3001.

## 2. TLS

Place certificates at:

- `deploy/certs/fullchain.pem`
- `deploy/certs/privkey.pem`

Until certificates exist, Nginx will not serve HTTPS. Obtain them with Let's Encrypt on the host, then copy into `deploy/certs`.

## 3. Start (manual)

```bash
cd /opt/aether-realty
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
curl -fsS https://crm.yourdomain.com/health
```

First login: `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD`. Change the password immediately. Paste Gemini (with a Models API model ID), Twilio/Meta, Google Calendar, Deepgram, and ElevenLabs on Integrations. Set `GEMINI_MODEL` from the Models API for that key; do not guess IDs.

## 4. Backups

```bash
# Nightly dump
sudo bash deploy/backup.sh

# Restore a gzipped dump
sudo bash deploy/restore.sh /opt/aether-realty/deploy/backups/latest.sql.gz
```

Add cron as root:

```bash
0 3 * * * /opt/aether-realty/deploy/backup.sh >> /var/log/aether-backup.log 2>&1
```

## 5. Rollback

1. `docker compose -f docker-compose.prod.yml stop api`
2. Restore the previous SQL dump with `deploy/restore.sh`
3. Check out or copy the previous application files
4. `docker compose -f docker-compose.prod.yml up -d --build`

Do not run `reset-dev.ps1` on a VPS. That script is local Docker only.

## 6. Optional n8n

Import `workflows/*.json` only if the agency needs n8n. Bind PostgreSQL credential `Postgres account`. Production webhooks should still point at the Node API.

## 7. Monitoring

- `/health` returns `{ ok, service, database, demo_mode, postgresql }` and HTTP 503 if PostgreSQL is down
- Dashboard Integrations → Verify authentication runs `POST /api/integrations/health` (auth probes only)
- Compose `restart: unless-stopped` on postgres, api, nginx
- Follow-up worker and outbound-call worker run in-process inside the API container
- Nginx upgrades `/webhooks/voice/stream` for Twilio Media Streams

## 8. Voice on the VPS

Set `PUBLIC_BASE_URL=https://crm.yourdomain.com` and `VOICE_MEDIA_STREAMS=true` after TLS works. Point the Twilio voice webhook at `/webhooks/voice/twilio`. Outbound calls require Twilio credentials on Integrations and recorded consent. This package does not place a test PSTN call for you.
