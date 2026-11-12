# Phase 1 checklist

- [x] Toolchain inspected: Node, npm and n8n available; Docker/psql/Supabase CLI absent.
- [x] Multi-tenant schema drafted with UUID keys and foreign keys.
- [x] RLS policies and tenant membership model added.
- [x] Idempotency, consent, audit and dead-letter records added.
- [x] Shared JSON contracts added.
- [x] Deterministic score calculator and unit scenarios added.
- [x] Local workflow/payload validation scripts added.
- [x] Fifteen workflow exports generated with modular boundaries.
- [x] Fifteen workflow exports imported into isolated n8n 2.39.6 profile.
- [ ] Apply migrations to a real PostgreSQL/Supabase instance.
- [ ] Configure n8n PostgreSQL credential.
- [x] Build and import Phase 2–4 workflow exports (credential-dependent execution remains).
- [ ] Authorize Gemini, Calendar, Twilio/WhatsApp and voice provider accounts.
- [ ] Execute provider-backed integration tests.
