# PostgreSQL migrations 001-015

Apply with `node backend/src/migrate.js` (PowerShell: `node backend\src\migrate.js`). Tracking table: `schema_migrations`.

| File | Required | Purpose | Depends on |
| --- | --- | --- | --- |
| `001_initial_schema.sql` | yes | Tenants, memberships, customers, leads, conversations, messages, appointments, follow-ups, properties, call_records, webhook_events. Includes `deepgram`/`elevenlabs` on `tenant_integrations`. | none |
| `002_indexes_constraints.sql` | yes | Indexes, uniqueness, tenant-reference guards, appointment exclusion. | 001 |
| `003_rls_policies.sql` | yes | `app.current_tenant_id()`, FORCE RLS, tenant isolation policies. | 001, 002 |
| `004_seed_demo_data.sql` | **no** | Optional local demo tenant only. **Not** applied by `migrate.js`. Production forbids `SEED_DEMO` / `SEED_ON_START`. | 001-003 |
| `005_qualification_reliability.sql` | yes | Qualification retry columns. | 001 |
| `006_platform_completion.sql` | yes | Users, images, PENDING category, `credential_vault`, sessions. | 001, 005 |
| `007_auth_lookup_policies.sql` | yes | Login/webhook lookups before tenant context. | 003, 006 |
| `008_multi_intent.sql` | yes | `lead_intent` vs `lead_temperature`. Preserves existing rows. | 001, 006 |
| `009_followup_lifecycle.sql` | yes | Follow-up statuses, processing lock, Twilio on `call_records.provider`. | 001 |
| `010_voice_realtime.sql` | yes | Voice session/outbound job tables, call CRM fields. | 001, 009 |
| `011_voice_compliance.sql` | yes | DNC, inbound inquiry consent, session recovery, Deepgram/ElevenLabs provider check. | 010 |
| `012_voice_providers.sql` | yes | Idempotent upgrade: `tenant_integrations` CHECK includes `deepgram` and `elevenlabs`. | 001, 011 |
| `013_rls_backend_role.sql` | yes | Treat Docker `DATABASE_USER=aether` as backend; FORCE RLS on `voice_sessions` and `outbound_call_jobs`. | 003, 010 |
| `014_rls_require_tenant_context.sql` | yes | `can_access_tenant` false when `app.tenant_id` is unset; backend queue-scan policies for follow-up and outbound workers. | 003, 013 |
| `015_tenant_reference_guards.sql` | yes | Replaces `app_assert_same_tenant_reference()` and attaches same-tenant triggers to tables added after 002 (`property_images`, `conversation_sessions`, `voice_sessions`, `outbound_call_jobs`) plus original CRM tables. NULL references allowed. Missing rows raise `23503`. Cross-tenant FKs raise `23514`. Does not delete data. | 002, 006, 008, 010 |

Fresh install: run 001, 002, 003, 005-015 in that order. Then optionally seed with `node backend/src/seed.js` (not 004 in production).

Upgrade: `migrate.js` skips filenames already in `schema_migrations`. All files after 001 use `IF NOT EXISTS` / `DROP CONSTRAINT IF EXISTS` / `CREATE OR REPLACE` and do not delete customer rows. 015 is safe on databases that already have 002 triggers; it drops and recreates the same trigger names.

Tenant isolation: every business table has `tenant_id`. RLS uses `app.can_access_tenant(tenant_id)`. Application queries still run inside `withTenant()`. 015 adds a second database boundary so a trusted backend cannot mix a lead from tenant A with a customer from tenant B.

Do not run `004_seed_demo_data.sql` against a live agency database.

## 015 behavior (unit-tested in code; live PostgreSQL not available in this packaging environment)

| Case | Expected |
| --- | --- |
| Same-tenant `customer_id` / `lead_id` / `agent_id` | allowed |
| Cross-tenant reference | rejected (`23514`) |
| NULL optional FK (`lead_id`, `appointment_id`, `call_record_id`) | allowed |
| Missing referenced row | rejected (`23503`) |
| Tables without the referenced column | skipped by the function |
| Table not yet created (`to_regclass` null) | trigger attach skipped |
