# Integration Configuration & Architecture

All integrations are classified accurately. `DEMO_MODE` adapters provide local development and automated testing simulation; they are not live external provider calls.

| Integration | Status | How to Enable | What DEMO_MODE Does |
| --- | --- | --- | --- |
| Website Chat / Ingest | Fully working locally | `X-Tenant-Api-Key` | Real HTTP path; Gemini uses demo extraction or live key if set |
| Dashboard CRM | Fully working locally | Login (`owner@demo.local`) | None (real PostgreSQL data) |
| PostgreSQL Database | Fully working locally | Docker Compose (`postgres:16`) | None (live database with RLS and schema 015) |
| Follow-Up Queue Worker | Fully working locally | In-process worker or `/api/followups/run` | Marks SENT only after provider adapter confirms; QUEUED is not SENT |
| Gemini AI Extraction | Tested & fallback ready | Set `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Deterministic local JSON response without calling external API |
| Twilio SMS / WhatsApp | Tested & mapped | Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_FROM` | Returns synthetic SIDs, records delivery status accurately |
| Meta WhatsApp Cloud API | Tested & mapped | Set `META_PHONE_NUMBER_ID`, `META_WHATSAPP_ACCESS_TOKEN`, `META_APP_SECRET` | Expands multi-entry envelopes, records inbound/statuses safely |
| Google Calendar | Tested & mock-ready | Set OAuth refresh token on Integrations page | Local weekday business-hour slots; simulated event creation |
| Twilio Inbound Voice | Gather locally; Media Streams with public HTTPS | `/webhooks/voice/twilio` | TwiML is generated; no live PSTN call |
| Twilio Media Streams | Requires `PUBLIC_BASE_URL` HTTPS + `VOICE_MEDIA_STREAMS=true` | `/webhooks/voice/stream` | Simulated in DEMO_MODE; fallback to Gather |
| Twilio Outbound Voice | Consent + TCPA hours; requires credentials | `/api/voice/outbound` | Synthetic CallSid in DEMO_MODE; respects TCPA window |
| Voice Simulator | Fully working locally | Dashboard Calls page or `POST /api/voice/simulate` | Simulates conversation turn without PSTN network |
| Retell / Vapi | Transcript ingest only | POST `/webhooks/voice` | Stores call transcript; not the primary live receptionist |
| Email Follow-Up | In-process simulation | SMTP credentials or Resend API key | Skipped or marked simulated unless credentials configured |
| n8n Workflows | Workflow JSONs validated | Import into n8n instance | Workflows 01-16 valid and structured for production execution |
| Provider Health | Presence vs Auth | Dashboard Integrations → Verify authentication | Distinguishes CONFIGURED vs AUTHENTICATION VERIFIED vs OPERATIONAL |

---

## Health Status Rules

Dashboard Integrations reports one of:
1. `not configured`
2. `configured` (credentials present in vault or environment)
3. `authentication verified` (lightweight probe succeeded)
4. `operational` (reserved strictly for PostgreSQL `SELECT 1` or active live loop)
5. `temporarily unavailable`
6. `failed`

- Credential presence alone never reports `authentication verified`.
- Successful probe to Gemini, Twilio, Meta, Deepgram, ElevenLabs, or Google Calendar reports `authentication verified`.
- PostgreSQL `SELECT 1` is the only check that reports `operational`.
- n8n status reports `configured` when `N8N_EDITOR_BASE_URL` is set. It is never marked operational from dashboard probes.
- `POST /api/integrations/health` with `{ "probe": true }` runs non-destructive authenticated probes (cached via `HEALTH_CACHE_MS`, default 60s). Credentials are never exposed.

---

## Gemini & Fallback Routing

- Set `GEMINI_API_KEY` in environment or encrypted in `credential_vault`.
- Set `GEMINI_MODEL` (e.g. `gemini-2.0-flash`) and `GEMINI_FALLBACK_MODEL` (e.g. `gemini-1.5-flash`).
- When primary Gemini calls return HTTP 429, 503, or invalid/empty response bodies, the runtime automatically fails over to `GEMINI_FALLBACK_MODEL`.
- Outside of `DEMO_MODE=true`, missing `GEMINI_MODEL` throws an explicit error and halts extraction.
- **Scoring Invariant**: Gemini extracts customer facts; the deterministic scoring engine computes final scores and lead temperatures (`HOT`, `MEDIUM`, `COLD`, `PENDING`). Gemini is forbidden from assigning lead scores or temperatures directly.

---

## WhatsApp & SMS Integration

- **Meta Cloud API Envelopes**:
  - Webhooks receiving `whatsapp_business_account` objects are processed by `metaWebhook.js` (backend) and `Normalize message and opt-out` (WF03).
  - Handles single and multiple `entry` items containing both `messages` (text and interactive button replies) and `statuses` (sent, delivered, read, failed).
  - `statuses` updates existing message records idempotently using `status:<wamid>:<status>` without generating phantom customer records.
- **Twilio SMS / WhatsApp**:
  - Handles standard Twilio webhook parameters (`From`, `To`, `Body`, `MessageSid`).
  - WhatsApp numbers prefixed with `whatsapp:` are automatically normalized.
- **Opt-Out Compliance**:
  - Standard opt-out keywords (`STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`) record customer consent opt-out, cancel all active follow-up sequences, mark leads as `opted_out`, and add the number to the tenant DNC table.
- **Duplicate Protection**:
  - Webhook events are checked on `(tenant_id, provider, external_event_id)`: duplicate events update status to `'duplicate'` and immediately bypass AI reply generation.
- **Failure Tracking**:
  - Any provider error or missing message ID marks the outbound message as `delivery_status: 'failed'`. Failed sends are never marked `'delivered'` or `'sent'`.

---

## Human Takeover & Escalation

- Explicit human requests (`"speak to an agent"`, `"real person"`, etc.) trigger immediate AI pause.
- Conversation state transitions to `human_requested` and `human_takeover = true`.
- WF16 notifies assigned agents via WF12 (`12_human_takeover.json`).
- While `human_takeover = true`, automated replies and automated lead qualifications are completely suppressed.
