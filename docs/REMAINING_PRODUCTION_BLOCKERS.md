# Remaining production blockers

Honest list. Nothing here is claimed as live-verified unless a command in this session proved it.

## Must configure on the client VPS (not in git)

- Unique `DATABASE_PASSWORD`, `APP_ENCRYPTION_KEY`, `BOOTSTRAP_ADMIN_PASSWORD`
- `CORS_ORIGIN=https://crm.yourdomain.com`
- `NODE_ENV=production` and `DEMO_MODE=false`
- TLS files at `deploy/certs/fullchain.pem` and `deploy/certs/privkey.pem`
- Oracle NSG: 22/80/443 only; never 5432 or 3001
- Gemini key on Integrations or `GEMINI_API_KEY`, plus `GEMINI_MODEL` from the Models API for that key
- Twilio or Meta credentials for WhatsApp/SMS
- Google Calendar OAuth refresh token for real free/busy and event insert
- `REQUIRE_WEBHOOK_SIGNATURES=true` plus Twilio/Meta secrets before public webhooks
- Apply `013_rls_backend_role.sql`, `014_rls_require_tenant_context.sql`, and `015_tenant_reference_guards.sql` on existing databases (`node backend/src/migrate.js`) so `DATABASE_USER=aether` is an RLS backend role, missing tenant context cannot leak rows, and same-tenant FK guards cover voice/session tables

## Voice receptionist is implemented; PSTN is not live-verified here

Code path exists:

- Gather TwiML at `/webhooks/voice/twilio` and `/webhooks/voice/twilio/gather`
- Media Streams WebSocket at `/webhooks/voice/stream` when `PUBLIC_BASE_URL` is HTTPS
- TCPA-gated outbound queue and worker
- Dashboard Calls CRM + `/api/voice/simulate`
- Deepgram Flux STT + ElevenLabs Flash v2.5 TTS when keys exist
- Session restore from `voice_sessions.live_state` across API instances

This environment has no Twilio/Deepgram/ElevenLabs/Gemini credentials and no public tunnel, so live PSTN, barge-in on a real call, Flux, ElevenLabs stream, and Gemini generateContent were not verified. Retell/Vapi remain transcript ingest only.

## Not live-verified in this environment

- Docker Compose (Docker binary not present; PostgreSQL 15 was installed directly)
- Real Gemini `generateContent`
- Real Twilio/Meta delivery
- Real Google Calendar insert
- Oracle VPS boot (package only)
- n8n live execution

Live in a prior session: `npm run test:integration` against Express on :3001; migrations 001-014; FORCE RLS as login role `aether`. This continuation session has no Docker and no `psql`; 015 was unit-tested in SQL/source form only.

## Optional

- n8n import of `workflows/*.json` (bind `REPLACE_WITH_*` credential ids after import)
- Email follow-up channel

This package is not production-ready until the VPS secrets, TLS, live Gemini model ID, provider webhooks, and migrations 013-015 against the agency database are configured and live-tested.
