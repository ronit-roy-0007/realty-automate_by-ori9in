# Testing guide

From the project root:

```text
npm test
```

That run covers JS syntax, 16 workflow JSON files, scoring, webhook contracts, conversation-engine structure, and backend unit tests. It does not need PostgreSQL.

With API and PostgreSQL running:

```text
API_BASE=http://127.0.0.1:3001 BOOTSTRAP_API_KEY=rea_demo_local_ingest_key npm run test:integration
```

Database verification should additionally cover:

1. Apply migrations to a disposable PostgreSQL/Supabase project.
2. Insert two tenants and confirm each tenant context can only read its own rows.
3. Replay the same webhook event and confirm the unique constraint rejects a duplicate.
4. Attempt two active appointments for the same agent and overlapping range; the second must fail.
5. Run the scenarios in `docs/phase-1-checklist.md` before connecting real providers.


## RC1 inventory regression safety

The database-backed RC1 regression suite writes fixture tenants and properties. It is deliberately excluded from the default `npm test` command.
Run it only against a dedicated disposable PostgreSQL database whose database name contains `test`:

PowerShell:

```powershell
$env:AETHER_TEST_DATABASE_URL = 'postgresql://USER:PASSWORD@HOST:5432/aether_test'
npm run test:integration
```

The integration test refuses to start unless `AETHER_TEST_DATABASE_URL` is set and its database name contains `test`. Apply database migrations to that test database first. Never point this variable at the working/demo/production database.

Property transaction types must be explicitly selected when creating or editing a listing. Existing listings are marked unverified by migration 017 and are excluded from AI recommendations until an agency confirms their transaction type.
