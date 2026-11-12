# Workspace 13 completion audit

Inspected frontend, backend, migrations 001-015, Docker files, Windows scripts, tests, and n8n workflows. The application was not rebuilt from scratch. Work continued from the existing `/workspace` tree.

## This pass (Workspace 13)

- Completed migration 015 trigger attach (was function-only).
- Provider health: presence vs authentication vs operational.
- Integrations manual Verify authentication (`POST /api/integrations/health`).
- Meta delivery callbacks; production webhook-secret env check.
- Unit tests for health honesty and 015 SQL. Live PostgreSQL / provider HTTP were not available.

## Prior pass (Workspace 12)

- Independently re-ran `npm test`, `npx tsc --noEmit`, `npx vite build`, and `npm run test:integration`.
- Installed PostgreSQL 15 in that environment (Docker unavailable) and executed migrations 001-014 against a live cluster.
- Live FORCE RLS as `DATABASE_USER=aether`: after 014, missing `app.tenant_id` no longer returns other tenants' customers.
- Upgrade path 013 still enables FORCE RLS on `voice_sessions` and `outbound_call_jobs`.
- Fixed three defects found by those runs (RLS NULL comparison, demo sell/RENT_OUT misclassify, Twilio consent `$3` bind).

## Prior working surface (Workspace 10 / 09 / 05)

Prior notes below remain unless contradicted above.

## Working

- React dashboard: Overview, CRM (five intent tabs), Inbox, Properties, Appointments, Agents, Follow-ups, Reports, Integrations, Receptionist settings, Calls
- Auth sessions, tenant memberships, hashed website API keys
- Website ingest and website chat (401 without a valid key)
- Five-intent scoring, conversation memory, identity matching
- Inventory match against live `properties` rows
- Encrypted credential vault
- Optional n8n JSON (16 workflows)
- Local integration suite against Express + PostgreSQL in DEMO_MODE

## Security

- Website ingest: no default-tenant fallback
- Follow-up HTTP send: no longer accepts `body.tenant_id` without a worker key
- Production `demoTenantFallback()` returns null
- Human takeover cancels active follow-up sequences
- Seed never overwrites existing admin passwords; production forbids `SEED_DEMO` / `SEED_ON_START`
- `/health` returns HTTP 503 when PostgreSQL is down
- Production `validateEnv` rejects weak keys, `DEMO_MODE=true`, `CORS=*`, missing webhook signatures
- Docker production entrypoint migrates only; it never seeds
- Voice Twilio routes are signature-gated in production (unit-tested helpers; not live-verified against Twilio)
- RLS backend role includes `aether` (SQL plus live PostgreSQL execution in this session)
- `app.can_access_tenant()` returns false when `app.tenant_id` is unset (014). Login lookup tables still allow backend SELECT without tenant context by design (007).

## Voice

- Twilio Gather locally; Media Streams when public HTTPS / `VOICE_MEDIA_STREAMS=true`
- Session state in `voice_sessions` (`live_state`, `generation`) for multi-instance recovery
- CRM `call_records` with direction/outcome/purpose
- STT: Deepgram Flux streaming; TTS: ElevenLabs Flash v2.5; Gemini for replies (code paths; not live)
- TCPA outbound purposes only; calling hours 08:00-21:00 called-party local time; DNC table
- Inbound inquiry consent is not marketing consent
- Dashboard Calls page, `/api/calls`, `/api/voice/simulate`, `/api/voice/outbound`
- Inbound Gather webhook now persists consent without the `$3` jsonb type error

## Gemini

- No hardcoded Flash IDs in env, docker-compose, n8n workflows, or frontend defaults
- `GEMINI_MODEL` / `GEMINI_FALLBACK_MODEL` must be set from the Models API for the key
- Unset `GEMINI_MODEL` is an error outside DEMO_MODE
- Fallback only on 5xx / empty / parse — not on 401/403/429
- DEMO_MODE extraction reads Customer text / Latest message, not instruction examples
