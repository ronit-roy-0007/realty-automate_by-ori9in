# Security baseline

## Required controls

- Serve n8n and every webhook over HTTPS outside local development.
- Verify provider signatures and timestamp tolerance before parsing business data.
- Resolve tenant identity from an API-key hash, signed provider mapping or authenticated backend session. Ignore arbitrary public `tenant_id` fields.
- Keep provider credentials in n8n credentials or an external secret manager. Do not place secrets in workflow JSON, SQL seed data, logs or ordinary tenant configuration.
- Use a dedicated database role with only the permissions required by n8n. Use Supabase `service_role` only in a server-side trusted environment and never in a browser.
- Keep RLS enabled. RLS is a defense layer, not a replacement for API authorization.
- Apply rate limits at the reverse proxy and webhook layer.
- Redact phone, email, access tokens and transcript content from operational logs where not required.
- Retain and delete PII according to tenant policy and applicable law.

## Tenant authorization

Dashboard users must be represented in `tenant_memberships`; every query is scoped to the authenticated tenant and role. Provider webhooks must map the provider account to `tenant_integrations` before creating `webhook_events`. Cross-tenant IDs are treated as not found, not as a reason to disclose data.

FORCE RLS is enabled on business tables. `app.can_access_tenant()` returns false when `app.tenant_id` is unset, including for backend role `aether`. Application queries that read tenant data must run inside `withTenant()`. Login, API-key, session, and provider-account lookups remain backend-visible without tenant context (migration 007) so authentication can resolve a tenant first. Follow-up and outbound workers may SELECT due queue rows without tenant context, then process each job inside `withTenant()`.

## Messaging and housing safeguards

Consent, opt-out and channel policy are stored explicitly. STOP and equivalent requests cancel marketing follow-ups. WhatsApp templates and outbound calling rules must be configured per provider and jurisdiction. Lead scoring is commercial prioritization only; it must not make housing eligibility, pricing, access, steering or protected-characteristic decisions. Human review is required for uncertain, sensitive or escalated cases.

This project provides technical controls and documentation; it does not guarantee compliance with TCPA, CAN-SPAM, Fair Housing, WhatsApp policies or state privacy laws. Have counsel review consent language, recording disclosure, DNC, and calling-hour rules before outbound voice or marketing.

Inbound inquiry consent is stored separately from marketing/voice consent. An inbound call never authorizes future marketing calls.
