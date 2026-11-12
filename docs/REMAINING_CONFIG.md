# Remaining manual configuration

The application runs in DEMO_MODE without these. Production on a client VPS requires them.

## Required on every VPS

| Variable | Purpose |
| --- | --- |
| `DATABASE_PASSWORD` | PostgreSQL password |
| `APP_ENCRYPTION_KEY` | AES key for `credential_vault` (32+ bytes, unique per client) |
| `BOOTSTRAP_ADMIN_EMAIL` / `BOOTSTRAP_ADMIN_PASSWORD` | First operator login; change after seed |
| `BOOTSTRAP_API_KEY` | Optional first website ingest key |
| `CORS_ORIGIN` | Public dashboard origin |
| `DEFAULT_TIMEZONE` | Agency timezone for slots and follow-ups |

## Provider credentials (Integrations page or env)

Paste into the dashboard Integrations page after login. Values are encrypted in `credential_vault` on that VPS only.

- Gemini: API key (`GEMINI_API_KEY` or `USER_LLM_API_KEY`). Set `GEMINI_MODEL` / `GEMINI_FALLBACK_MODEL` from the Models API for that key. Do not guess IDs.
- Twilio: Account SID, Auth Token, WhatsApp/SMS From number (`TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN`).
- Meta Cloud API: access token, phone number ID, app secret.
- Google Calendar: OAuth client id/secret and refresh token for the agency calendar.
- Deepgram: API key for Flux streaming STT.
- ElevenLabs: API key and optional voice ID for Flash v2.5 TTS.

## Webhook security (production)

Set `REQUIRE_WEBHOOK_SIGNATURES=true` (ignored in DEMO_MODE).

Also set:

- `TWILIO_AUTH_TOKEN` for Twilio request validation
- `META_APP_SECRET` for Meta `X-Hub-Signature-256`
- `WHATSAPP_VERIFY_TOKEN` for Meta webhook handshake

Website ingest uses header `X-Tenant-Api-Key`. Create keys on Integrations; the raw key is shown once. Invalid or missing keys return 401. Website chat and website lead capture never fall back to `DEFAULT_TENANT_ID`.

Follow-up worker send endpoint `/webhooks/followup-send` requires `X-Tenant-Api-Key` or `FOLLOWUP_WORKER_KEY`. The in-process worker (`startFollowupWorker`) does not call that HTTP endpoint; it sends directly. Set `DISABLE_FOLLOWUP_WORKER=true` only in tests.

## n8n (optional)

Import `workflows/*.json` in the order in `docs/VPS_DEPLOYMENT.md`. Bind PostgreSQL credential `Postgres account`. Production webhooks should point at the Node API, not n8n, when using this dashboard.

## What DEMO_MODE does

- Gemini extraction/conversation returns deterministic local JSON instead of calling Google.
- Twilio/Meta send adapters log and persist outbound rows without hitting the network.
- Calendar falls back to weekday office-hour slots when Google free/busy is not configured.
- Inventory still reads live `properties` rows and never invents listings.
- Voice STT/TTS stay local (empty transcript / mulaw tone) unless Deepgram and ElevenLabs keys exist.

## Voice

| Variable | Purpose |
| --- | --- |
| `PUBLIC_BASE_URL` | HTTPS origin Twilio can reach |
| `VOICE_MEDIA_STREAMS` | Force Media Streams even if URL detection fails |
| `DEEPGRAM_API_KEY` | Flux streaming STT |
| `ELEVENLABS_API_KEY` / `ELEVENLABS_VOICE_ID` | Flash v2.5 TTS |
| `GEMINI_TTS_MODEL` / `GEMINI_TTS_VOICE` | Optional Gemini TTS fallback (unset = skip) |
| `GEMINI_STT_MODEL` | Optional Gemini STT fallback (unset = skip) |
| `DISABLE_OUTBOUND_WORKER` | Tests only |
