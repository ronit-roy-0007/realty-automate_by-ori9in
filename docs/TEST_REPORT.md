# Test Report — 2026-11-07 (Workspace 15 RC1 Continuation)

All commands listed below were executed directly in this Workspace 15 environment with actual outputs and exit codes recorded.

## Test Environment
- **OS**: Windows (PowerShell)
- **Node.js**: v24.19.0, npm 11.2.0
- **PostgreSQL**: PostgreSQL 16 (Docker container on `127.0.0.1:5432`)
- **Backend API**: Running on `http://127.0.0.1:3001` (`DEMO_MODE=true`)
- **Git**: MinGit portable (v2.56.0.windows.4)

---

## 1. Full Unit & Contract Test Suite (`npm test`) — PASS

**Command**: `npm.cmd test` from workspace root. **Exit Code**: `0`.

| Test Suite / Script | Target / Modules | Result | Details |
| --- | --- | --- | --- |
| `scripts/check_js.js` | Full repository JS syntax | **PASS** | Checked 69 files with `node --check`. No syntax errors. |
| `scripts/validate_workflows.js` | n8n workflow schemas | **PASS** | Validated 16 workflow JSON files against structure/connection rules. |
| `scripts/test_lead_scoring.js` | Deterministic scoring engine | **PASS** | All 8 profiles scored correctly: hotBuy (100), hotSell (98), hotRent (100), landlord (100), investor (100), medium (71), pending (0), cold (41). |
| `scripts/test_webhooks.js` | Webhook ingestion contracts | **PASS** | Contracts verified for website (buy), voice (call_completed), message (inbound_message), optOut (opt_out). |
| `scripts/test_conversation_engine.js` | WF03/WF16/WF12/WF04 graph & 15-point conversation verification | **PASS** | 15-point coverage verified: valid response, markdown JSON, invalid/empty response, fallback success/failure, customer facts persistence, null overwrite protection, budget range validation, property/timeline validation, tenant isolation, qualification handoff threshold, takeover qualification suppression, Meta multi-entry/messages/statuses, duplicate event deduplication, failed provider status tracking, human escalation routing. |
| `backend/src/tests/api.test.js` | Express route handlers & auth | **PASS** | Login, tokens, CRUD, validation. |
| `backend/src/tests/intents.test.js` | Intent categorization & flows | **PASS** | BUY, SELL, RENT, RENT_OUT, INVEST normalized and routed. |
| `backend/src/tests/identity.test.js` | Customer & lead identity resolution | **PASS** | Phone normalization, deduplication, conversation binding. |
| `backend/src/tests/gemini.test.js` | Gemini model ranking & parse | **PASS** | Flash model rankings, JSON cleanup, retry/fallback predicates. |
| `backend/src/tests/crypto.test.js` | Hash & encryption utilities | **PASS** | Deterministic SHA256, AES-256-GCM vault encryption. |
| `backend/src/tests/messaging.test.js` | Signature & provider formatting | **PASS** | Twilio/Meta signature validation, delivery status mapping. |
| `backend/src/tests/inventory.test.js` | Property matching & recommendations | **PASS** | Inventory filtering, budget/bedroom recommendations. |
| `backend/src/tests/followupWorker.test.js` | In-process follow-up queue worker | **PASS** | Sequence scheduling, quiet hours, state transitions. |
| `backend/src/tests/env.test.js` | Environment validation rules | **PASS** | Required secret checks, production vs demo safeguards. |
| `backend/src/tests/voice.test.js` | Voice synthesis & TwiML | **PASS** | TwiML generation, audio simulation, interruption handling. |
| `backend/src/tests/tcpa.test.js` | Consent & compliance enforcement | **PASS** | DNC enforcement, quiet hours, opt-out propagation. |
| `backend/src/tests/seed.test.js` | DB bootstrap & initial tenants | **PASS** | Default tenant and demo account bootstrap. |
| `backend/src/tests/security.test.js` | Tenant isolation & RLS policies | **PASS** | Cross-tenant access blocked, reference triggers verified. |
| `backend/src/tests/health.test.js` | Provider health state machine | **PASS** | CONFIGURED vs AUTH_VERIFIED vs OPERATIONAL rules enforced. |
| `backend/src/tests/migrate.test.js` | Migration safety & triggers | **PASS** | Migration discovery, upgrade safety, trigger integrity. |
| `backend/src/tests/customerFacts.test.js` | Customer facts service unit tests | **PASS** | Sanitization, merge logic, handoff threshold, tenant persistence. |
| `backend/src/tests/metaWebhook.test.js` | Meta webhook service unit tests | **PASS** | Envelope expansion, multi-entry, status mapping, human detection. |

---

## 2. Integration Test Suite (`npm run test:integration`) — PASS

**Command**: `npm.cmd run test:integration` from workspace root. **Exit Code**: `0`.

- **Live Backend API**: Verified at `http://127.0.0.1:3001`
- **PostgreSQL**: Live connection verified, migration 015 applied.
- **Results**:
  - Ingestion of website leads, conversations, and webhook events verified.
  - Multi-entry Meta payloads (messages + delivery statuses) verified.
  - Delivery statuses update messages without creating customers.
  - Duplicate webhook events detected via DB conflict constraint and prevented from reprocessing.
  - Output: `Integration tests passed { lead_id: '...', category: 'HOT', conversations: 12, leads: 11 }`

---

## 3. Database Migrations & Seeding — PASS

- `node src/migrate.js`: Migrations 001 through 015 verified. Migration `015_tenant_reference_guards.sql` applied. **Exit Code**: `0`.
- `node src/seed.js`: Seeded initial tenant and admin credentials safely. **Exit Code**: `0`.

---

## 4. Frontend Typecheck and Production Build — PASS

- `npm run typecheck` (`tsc --noEmit` from `frontend/`): **Exit Code**: `0`. Zero type errors.
- `npm run build` (`vite build` from `frontend/`): **Exit Code**: `0`. Built in 13.71s (`dist/index.html`, `dist/assets/index-*.css`, `dist/assets/index-*.js`).

---

## 5. Live Provider Status — NOT TESTED (Credentials Required)

The following live external third-party services were not tested with live carrier or production cloud credentials in this session (demo mode was used locally):
- Live Gemini API (`generateContent` with live production API key).
- Live Twilio carrier PSTN inbound/outbound calls.
- Live Twilio Media Streams public WebSocket (`wss://`).
- Live Deepgram Flux streaming STT.
- Live ElevenLabs streaming TTS.
- Live Meta WhatsApp Cloud API live message send.
- Live Google Calendar API OAuth event creation.
- Live n8n cloud execution.
