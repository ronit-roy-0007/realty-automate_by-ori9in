# Changelog

## 2026-11-07 — RC1 Completion & Final Verification (Workspace 15)

### Fixed
- **Stale Backend Process**: Identified and terminated outdated in-memory API process on port 3001; restarted API with Workspace 15 services and live PostgreSQL connection.
- **Integration Test Assertions**: Resolved `metaMulti.data.events` multi-entry assertion in `scripts/integration_test.js` against the live `/webhooks/messaging` endpoint.
- **VM Script Context in Test Harness**: Fixed n8n node code execution in `scripts/test_conversation_engine.js` by scoping inside closure functions to support top-level returns and cross-context plain object comparisons.
- **Documentation Alignments**: Corrected outdated claims in `workflow16_setup.md`, `docs/INTEGRATIONS.md`, and `docs/TEST_REPORT.md` regarding Meta webhook normalization, qualification handoff, and takeover notification.

### Added
- **15-Point Conversation Engine & Workflow Verification Suite**: Extended `scripts/test_conversation_engine.js` to comprehensively verify:
  1. Valid Gemini structured JSON responses.
  2. Markdown-fenced (` ```json `) response unwrapping.
  3. Invalid/empty Gemini responses triggering fallback messages and escalation.
  4. Dual-model Gemini fallback routing (`GEMINI_MODEL` failover to `GEMINI_FALLBACK_MODEL`).
  5. Extracted customer facts persistence into PostgreSQL leads table.
  6. Protection against null/empty values overwriting existing lead facts (`COALESCE`).
  7. Rejection of invalid budget ranges (inverted ranges, negatives, non-numerics).
  8. Rejection and normalization of property types and purchase timelines.
  9. Strict tenant isolation across all lead and conversation update queries.
  10. Qualification handoff gating (only triggers when >= 3 core facts exist).
  11. Human takeover qualification suppression (automated qualification blocked during active takeover).
  12. Meta WhatsApp multi-entry envelope expansion (text messages, button replies, delivery statuses).
  13. Idempotent duplicate inbound event handling via webhook conflict detection.
  14. Provider send failure tracking (failed outbound requests never become `delivered`).
  15. Explicit human request detection and escalation routing to Workflow 12.
- **Deterministic Scoring Invariant**: Enforced that Gemini only extracts facts, while deterministic scoring in Workflow 04 and backend scoring engine computes final lead score and temperature.
- **Live Database Migration 015**: Applied `015_tenant_reference_guards.sql` to live PostgreSQL on `127.0.0.1:5432`.
- **Frontend Verification**: Installed dependencies via `npm ci` from package-lock.json; verified typecheck (`tsc --noEmit`) and production build (`vite build`).

### Verified
- `npm test`: **PASS** (69 JS files syntax check, 16 workflows validated, 8 lead scoring profiles, 4 webhook contracts, 15-point conversation engine, 17 backend test suites).
- `npm run test:integration`: **PASS** (tested against live API on :3001 and PostgreSQL on :5432).
- Frontend production build: **PASS** (Vite 6.4.5, 2061 modules transformed, 0 errors).

### Fixed
- Migration `015_tenant_reference_guards.sql` now attaches same-tenant triggers, including tables added after 002 (`property_images`, `conversation_sessions`, `voice_sessions`, `outbound_call_jobs`). Previously 015 only replaced the function.
- Provider health no longer treats credential presence as authentication. Presence is CONFIGURED; live probes are AUTHENTICATION VERIFIED; only PostgreSQL `SELECT 1` may be OPERATIONAL.
- Production `validateEnv` requires `TWILIO_AUTH_TOKEN` or `META_APP_SECRET` when webhook signatures are enforced.
- Meta WhatsApp delivery callbacks (`statuses`) update `messages.delivery_status` with duplicate protection.

### Added
- `POST /api/integrations/health` plus Integrations **Verify authentication** button.
- Lightweight auth probes for Gemini Models API, Twilio Account API, Meta Graph phone number, Deepgram projects, ElevenLabs user, Google OAuth refresh, Resend domains.
- `backend/src/tests/migrate.test.js` for 015 discovery and trigger coverage.
- `TWILIO_ACCOUNT_SID` in `.env.example` and Compose files.

### Unchanged
- VoiceStudio remains unused. Deepgram + ElevenLabs remain the voice architecture.
- No live PSTN, WhatsApp, Gemini generateContent, Calendar insert, or VPS boot in this environment.

## 2026-11-06 — Live test pass, RLS tenant context, voice webhook (Workspace 12)

### Fixed
- `app.can_access_tenant()` no longer treats `uuid <> NULL` as unknown. Backend role `aether` without `app.tenant_id` cannot SELECT other tenants' customers/leads.
- DEMO_MODE Gemini extraction classifies customer text only, so "I want to sell my house" is SELL even when the prompt contains landlord examples.
- Inbound Twilio webhook consent insert casts `jsonb_build_object('call_sid', $3::text)` so PostgreSQL no longer returns `42P18`.
- Follow-up due-job scan no longer JOINs `leads` outside `withTenant()` (leads remain tenant-scoped after 014).

### Added
- Migration `014_rls_require_tenant_context.sql` for existing databases; backend queue-scan policies on follow-up and outbound job tables.
- Live PostgreSQL verification of migrations 001-014, 013 upgrade FORCE RLS on voice tables, and `DATABASE_USER=aether` isolation.

## 2026-11-06 — Production RLS, signed voice webhooks (Workspace 10)

### Fixed
- RLS `app.is_backend_role()` now includes Docker `DATABASE_USER=aether` (and superuser), so FORCE RLS no longer blocks the production API.
- `app.current_tenant_id()` accepts `app.tenant_id` for any backend role, not only `n8n_app`/`postgres`.
- Twilio voice webhooks (`/webhooks/voice/twilio`, gather, transfer, status) and Media Streams upgrades require a valid `X-Twilio-Signature` when `REQUIRE_WEBHOOK_SIGNATURES=true`.
- Voice follow-up sequences map to SMS instead of silently falling back through an unlisted channel.

### Added
- Migration `013_rls_backend_role.sql` for existing databases; FORCE RLS on `voice_sessions` and `outbound_call_jobs`.
- `backend/src/tests/security.test.js` for role SQL, webhook signature helpers, and voice-to-SMS mapping.

## 2026-11-06 — Final completion pass (Workspace 09)

### Fixed
- Workflow 03 persist now connects to `Should run AI` (was a missing `Should skip AI` target).
- Workflow 16 Gemini fallback only runs when `GEMINI_FALLBACK_MODEL` is set; takeover notify calls Workflow 12 then restores the conversation payload before Twilio/Meta send.
- Workflow 12 resolves `agent_email` from the assigned agent, skips Gmail when empty, and accepts sub-workflow calls.
- Media Streams barge-in no longer resets mid-turn; interrupted generations skip playback.
- `tenant_integrations` accepts `deepgram` and `elevenlabs` on fresh install and on upgrade (011).
- Voice/conversation Gemini calls pass vault `fallback_model` through `resolveGenerationModels`.

### Added
- `docs/MIGRATIONS.md` for 001-011 order, optional 004, and upgrade behavior.

## 2026-11-06 — Real-time voice receptionist (Workspace 05)

### Added
- Twilio Gather locally and Media Streams at `/webhooks/voice/stream` when public HTTPS is set.
- Migration `010_voice_realtime.sql`: call direction/outcome/purpose, `voice_sessions`, `outbound_call_jobs`.
- Dashboard Calls page, `/api/calls`, `/api/voice/simulate`, TCPA-gated `/api/voice/outbound`.
- Unit tests: `voice.test.js`, `tcpa.test.js`, `seed.test.js`.
- `docs/VOICE.md` for Windows Gather vs tunnel Media Streams.

### Fixed
- Seed never overwrites existing admin passwords; production forbids `SEED_DEMO` / `SEED_ON_START`.
- Follow-up worker still treats QUEUED as not SENT; Twilio status is reconciled before retry.
- `/health` returns 503 when PostgreSQL is down.
- Production `validateEnv` rejects weak DB/encryption keys, demo mode, `CORS=*`, missing webhook signatures.
- Docker production entrypoint migrates only and never seeds.

### Changed
- `ws` is a backend dependency for Twilio Media Streams.
- n8n remains optional.

## 2026-11-06 — Local Windows + VPS packaging (account 5)

### Added
- `backend/src/env.js` loads `.env` and refuses weak production secrets.
- Migration `009_followup_lifecycle.sql` and `schema_migrations` tracking in `migrate.js`.
- Follow-up statuses PENDING/PROCESSING/QUEUED/SENT/FAILED/SKIPPED/CANCELLED with retries, backoff, and idempotency.
- Dashboard receptionist playground (`POST /api/receptionist/chat`) and Follow-ups "run now".
- Twilio inbound TwiML at `/webhooks/voice/twilio` and outbound `/api/voice/outbound`.
- Google Calendar event create when an appointment is booked.
- Extra demo listings (Plano rental, Irving duplex).
- Windows scripts: `setup.ps1`, `stop.ps1`, `test.ps1`, `reset-dev.ps1`; `start.ps1` loads `.env`.
- `docker-compose.prod.yml`, Nginx, `deploy/backup.sh`, `deploy/restore.sh`, `deploy/vps-setup.sh`.
- Docs: `docs/WINDOWS_LOCAL.md`, `docs/VPS_DEPLOYMENT.md`, `docs/INTEGRATIONS.md`, `docs/PRODUCTION_SECURITY.md`, `docs/BACKUP_ROLLBACK.md`, `docs/TEST_REPORT.md`, `docs/AUDIT.md`.

### Fixed
- Seed agents SQL missing comma.
- Follow-up worker no longer treats QUEUED as SENT; join no longer overwrites sequence id.
- Production `demoTenantFallback()` disabled; website ingest still 401 without API key.
- Human takeover cancels follow-up sequences.
- Receptionist page JSX wrapper around form + playground.

### Changed
- n8n remains optional. Core path is Node + PostgreSQL + in-process worker.

## 2026-11-06 — Multi-intent receptionist and CRM

### Added
- `lead_intent` (BUY/SELL/RENT/RENT_OUT/INVEST/UNKNOWN) separate from `lead_temperature` (HOT/MEDIUM/COLD/PENDING).
- Deterministic scoring v2, conversation memory, identity reuse, Node follow-up worker.
- CRM pipeline tabs, overview intent counts, five intent-focused demo agents.
- Website chat widget at `/widget/chat-widget.js`; website ingest requires a valid API key (401 otherwise).
- Docker Compose, Dockerfile, `start.ps1`, and `docs/WINDOWS_LOCAL.md`.

### Changed
- `followup-send` requires `x-tenant-api-key` or `FOLLOWUP_WORKER_KEY`.
- Messaging/voice still allow DEMO_MODE tenant fallback; website never does.

## 2026-11-06 — Operator dashboard and live API

### Added
- Express API (`backend/`) with JWT sessions, tenant-scoped dashboard routes, website/messaging/voice webhooks, and follow-up send adapter.
- React/TypeScript dashboard (`frontend/`) covering Overview, CRM, Inbox, Properties, Appointments, Follow-ups, Agents, Receptionist, Reports, Integrations.
- Encrypted `credential_vault` for Gemini, Twilio/Meta, and Google Calendar secrets on the client VPS.
- Website ingest API keys (`X-Tenant-Api-Key`); raw key shown once, SHA-256 hash stored.
- `backend/src/services/calendar.js` (Google free/busy or local office-hour slots).
- `backend/src/services/inventory.js` (live listing match; never invents availability).
- DEMO_MODE adapters for Gemini extraction/conversation and Twilio/Meta send when live keys are absent.
- Dashboard APIs: inventory matches, appointment availability, follow-up create, API-key CRUD, safer integrations upsert, image-upload property existence check.
- Unit tests: Gemini import/parse, crypto, messaging signatures, inventory formatter.
- `scripts/check_js.js` and `scripts/integration_test.js`.
- Seed demo agent and Demo Family Home listing.

### Fixed
- Extra `}` in `backend/src/services/gemini.js` before `module.exports`.
- Thin evidence or Gemini failure scores `PENDING`, never auto-COLD.
- Workflow 11 consent/opt-out gate; send URL no longer puts Gemini key in query.
- Integration upsert uses SELECT + UPDATE/INSERT to avoid NULL `external_account_id` unique-index collisions.
- Webhook raw-body capture and optional Twilio/Meta signature verification.

### Changed
- Dashboard is the operator console; n8n is optional automation.
- `start.sh` runs migrate + seed before `node src/index.js`.
- Health payload: `{ ok, service: 'aether-realty-api', database, demo_mode }`.

### Unchanged
- Workflow IDs: 03 `STWXoBv2ythnV487`, 16 `AiConvEngine16Aether01`, 04 `Gxv2PBvx7NIAmh8G`.
- Tenant-scoped PostgreSQL schema, RLS, scoring library, JSON contracts.

## Known remaining config (manual)

Live production still needs per-VPS values that are not committed:

- `DATABASE_PASSWORD`, `APP_ENCRYPTION_KEY`, `BOOTSTRAP_ADMIN_PASSWORD`
- Gemini key via Integrations or `USER_LLM_API_KEY`
- Twilio Account SID / Auth Token / WhatsApp From, or Meta WhatsApp token
- Google Calendar OAuth client + refresh token
- `REQUIRE_WEBHOOK_SIGNATURES=true` plus `TWILIO_AUTH_TOKEN` / `META_APP_SECRET` in production
- `CORS_ORIGIN` set to the public dashboard origin

## RC1 follow-up hardening — 2026-11-08

- Customer fact persistence now saves the full supported qualification field set (financial/decision readiness, seller/landlord/rental/investment fields, dates, and structured requirements) while preserving existing values when new messages omit them.
- Inventory matching no longer defaults an unknown intent to BUY and no longer infers rent-versus-sale from asking price or listing-name text.
- Added migration 017: legacy transaction types remain unverified until an agency explicitly confirms them. AI recommendations require `transaction_type_verified=true`.
- Property creation now requires an explicit transaction type; editing a transaction type verifies the listing. Demo seed listings and isolated regression fixtures are explicitly verified.
- Fixed the rental regression assertion to inspect the actual selected transaction type.
- Added inventory matching safety tests and isolated database regression-test safeguards. Database-writing regression tests are no longer part of the default test command.
