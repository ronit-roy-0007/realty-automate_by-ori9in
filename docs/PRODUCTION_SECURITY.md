# Production security checklist

Do not deploy until every item is completed for that agency VPS.

## Secrets

- [ ] Unique `APP_ENCRYPTION_KEY` (32+ bytes). Never reuse the example value.
- [ ] Unique `DATABASE_PASSWORD`. Never use `postgres` in production.
- [ ] Unique `BOOTSTRAP_ADMIN_PASSWORD`. Change immediately after first login.
- [ ] Unique `BOOTSTRAP_API_KEY` or generate ingest keys from Integrations.
- [ ] No development credentials committed or copied into production `.env`.
- [ ] Provider keys stored only in `credential_vault` or a secret manager.

## Network

- [ ] PostgreSQL is not published to the public internet.
- [ ] Firewall allows 22, 80, 443 only (Oracle security list + UFW).
- [ ] HTTPS certificates installed. HTTP redirects to HTTPS.
- [ ] `CORS_ORIGIN` is the public dashboard origin, not `*`.

## Application

- [ ] `NODE_ENV=production`
- [ ] `DEMO_MODE=false`
- [ ] `REQUIRE_WEBHOOK_SIGNATURES=true`
- [ ] `TWILIO_AUTH_TOKEN` and `META_APP_SECRET` set if those webhooks are public
- [ ] Website ingest uses hashed API keys. Invalid keys return 401.
- [ ] Voice and messaging webhooks resolve tenant from provider mapping or a valid API key. Production does not fall back to `DEFAULT_TENANT_ID`.
- [ ] Twilio voice webhooks (`/webhooks/voice/twilio`, gather, transfer, status, stream upgrade) reject unsigned requests when `REQUIRE_WEBHOOK_SIGNATURES=true`.
- [ ] Production `DATABASE_USER` (Compose default `aether`) is treated as an RLS backend role. Apply `013_rls_backend_role.sql` on existing databases.
- [ ] `PUBLIC_BASE_URL` is the HTTPS origin Twilio uses (needed for Media Streams).

## Data

- [ ] Migrations applied with `node src/migrate.js` (schema_migrations tracking, 001-015 except optional 004).
- [ ] `015_tenant_reference_guards.sql` applied so voice/session/property_image FKs cannot cross tenants.
- [ ] Nightly `deploy/backup.sh` scheduled.
- [ ] Restore tested once with `deploy/restore.sh` on a copy, not on live data first.
- [ ] Uploads volume persisted.

## Messaging / TCPA

- [ ] Outbound SMS/WhatsApp/calls only with recorded consent.
- [ ] STOP handling verified.
- [ ] Quiet hours respected (20:00-08:00 agency timezone) for SMS follow-ups.
- [ ] Outbound voice only for allowed purposes, 08:00-21:00 called-party local time.
- [ ] Inbound inquiry is not treated as marketing consent (`voice: true` is not set from an inbound call).
- [ ] DNC numbers are checked before outbound dial.
- [ ] Recording disclosure is spoken unless the agency disabled it.
- [ ] Human takeover cancels follow-up sequences.
- [ ] `SEED_ON_START=false` and `SEED_DEMO=false` on the production VPS.
- [ ] `/health` is monitored; 503 means PostgreSQL is down.

## n8n

- [ ] Optional. If unused, do not expose port 5678.
- [ ] If used, bind to localhost or VPN only.
