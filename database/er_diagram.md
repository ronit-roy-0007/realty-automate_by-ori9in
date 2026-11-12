# Entity relationship diagram

```mermaid
erDiagram
  TENANTS ||--o{ TENANT_MEMBERSHIPS : has
  TENANTS ||--o{ TENANT_API_KEYS : authenticates
  TENANTS ||--o{ TENANT_INTEGRATIONS : configures
  TENANTS ||--o{ IDEMPOTENCY_KEYS : protects
  TENANTS ||--o{ AGENTS : employs
  TENANTS ||--o{ CUSTOMERS : owns
  TENANTS ||--o{ PROPERTIES : inventories
  CUSTOMERS ||--o{ LEADS : creates
  AGENTS ||--o{ LEADS : assigned
  CUSTOMERS ||--o{ CONVERSATIONS : participates
  LEADS ||--o{ CONVERSATIONS : concerns
  CONVERSATIONS ||--o{ MESSAGES : contains
  CUSTOMERS ||--o{ CALL_RECORDS : makes
  LEADS ||--o{ CALL_RECORDS : relates
  CUSTOMERS ||--o{ APPOINTMENTS : books
  AGENTS ||--o{ APPOINTMENTS : hosts
  LEADS ||--o{ APPOINTMENTS : books
  LEADS ||--o{ FOLLOWUP_SEQUENCES : receives
  FOLLOWUP_SEQUENCES ||--o{ FOLLOWUP_LOGS : schedules
  LEADS ||--o{ LEAD_SCORE_HISTORY : changes
  LEADS ||--o{ AGENT_ASSIGNMENTS : assigned
  CUSTOMERS ||--o{ CONSENT_RECORDS : grants
  TENANTS ||--o{ WEBHOOK_EVENTS : receives
  TENANTS ||--o{ AUDIT_LOGS : records
  TENANTS ||--o{ DEAD_LETTER_EVENTS : quarantines
  TENANTS ||--o{ WORKFLOW_EXECUTIONS : traces
  TENANTS ||--o{ AI_REPORTS : generates
```

The complete column-level source of truth is the SQL migration set. Tenant foreign keys and RLS policies apply to every relationship; cross-tenant references are rejected by the trigger in migration `002`.
