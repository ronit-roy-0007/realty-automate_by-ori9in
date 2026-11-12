# Implementation guide

## Phase order

1. **Foundation** — apply migrations, verify RLS, run schema and scoring checks.
2. **Core lead pipeline** — import website, voice, messaging and qualification workflows; configure Gemini only after mock tests pass.
3. **Automation** — add booking, nurturing, requalification, inventory and assignment workflows.
4. **Operations** — add scheduler, human takeover, dashboard API, reports and monitoring.
5. **Validation** — run contract tests, replay tests, tenant isolation tests and provider sandbox tests.

## n8n import order

The eventual import order is:

1. Shared qualification and utility sub-workflows.
2. Website lead capture.
3. Voice receptionist integration.
4. Messaging channel integration.
5. Property recommendation and agent assignment.
6. Hot booking, medium nurture and cold engagement.
7. Dynamic requalification and centralized follow-up scheduler.
8. Human takeover.
9. Dashboard API and reporting.
10. Error monitoring.

Import with `n8n import:workflow --separate --input=workflows` or the n8n UI. Workflow JSON must be validated with `npm run validate` before import. The exports were imported successfully into an isolated n8n 2.39.6 profile. Activate production webhooks only after credentials, signature verification and database persistence are tested.

## Database migration order

Run `001` through `003` for a blank environment. `004` is optional demo data and must not be used as a production seed. For Supabase, run the SQL in the SQL editor or through the Supabase CLI. For a local PostgreSQL server, use `psql` or your migration runner.

## Phase 1 acceptance checks

- All migrations parse as PostgreSQL SQL and are ordered.
- All tenant tables use UUID foreign keys and RLS is enabled.
- Customer identity uniqueness is tenant-scoped and null-safe via partial indexes.
- Appointment overlap is rejected for active appointments at the database layer.
- Duplicate provider events are rejected by a tenant/provider/external-event unique index.
- Lead score output is deterministic, versioned and independent of contact frequency.
- Unknown AI fields remain unknown and cannot inject an arbitrary score.
