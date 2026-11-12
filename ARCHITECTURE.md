# Architecture

## Runtime flow

```mermaid
flowchart LR
  W[Website] --> WH[Secured channel webhook]
  V[Twilio voice] --> WH
  M[WhatsApp/Twilio SMS] --> WH
  WH --> N[Input normalization]
  N --> I[Identity matching]
  I --> DB[(Tenant-scoped PostgreSQL)]
  DB --> C[Conversation context]
  C --> G[Gemini extraction]
  G --> S[Deterministic scoring]
  S --> R[Action router]
  R --> H[Hot booking]
  R --> U[Medium nurture]
  R --> L[Cold engagement]
  R --> A[Human takeover]
  H --> DB
  U --> DB
  L --> DB
  A --> DB
  DB --> D[React dashboard via Express API]
```

The Node API is the supported operator path. n8n workflows remain importable automation; realtors use the dashboard, not n8n.

## Module boundaries

Each channel webhook (website, voice, WhatsApp/SMS) authenticates, normalizes, records idempotency and persists the inbound interaction. Qualification emits a routing decision only. Conversation, inventory match, calendar, assignment and outbound send are separate services. Gemini is replaceable; scoring is deterministic; provider adapters are isolated.

## Tenant boundary

Every business record has a non-null `tenant_id` and foreign key to `tenants`. Provider lookup happens before a business record is created. Dashboard requests must use an authenticated identity mapped through `tenant_memberships`; n8n service operations must set a trusted tenant context after resolving a stored API-key hash or provider account mapping. PostgreSQL RLS is enabled on tenant data as a second enforcement layer.

## Secret boundary

`tenant_integrations.configuration` stores non-secret settings and a `secret_ref` only. Access tokens and API keys are stored in `credential_vault` (encrypted with `APP_ENCRYPTION_KEY`) or in n8n credentials. The database schema does not provide a plaintext secret column.

## Reliability boundary

`webhook_events`, `idempotency_keys`, `followup_logs`, unique external IDs and the appointment exclusion constraint provide replay safety. Failed work is recorded in `dead_letter_events` with enough context for an authorized operator to retry or discard it.
