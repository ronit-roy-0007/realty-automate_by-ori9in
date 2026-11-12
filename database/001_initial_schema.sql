-- AI Real Estate Automation Infrastructure
-- Migration 001: core tenant-scoped entities.
-- PostgreSQL 15+ / Supabase compatible.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE IF NOT EXISTS tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  business_email text,
  timezone text NOT NULL DEFAULT 'America/Chicago',
  business_phone text,
  configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

-- A dashboard identity can belong to more than one tenant. The application must
-- still select exactly one active tenant context for each request.
CREATE TABLE IF NOT EXISTS tenant_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  role text NOT NULL DEFAULT 'agent' CHECK (role IN ('owner', 'admin', 'manager', 'agent', 'viewer')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);

-- Only a hash is stored. The raw key is shown once to an administrator and is
-- never persisted in this database.
CREATE TABLE IF NOT EXISTS tenant_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL,
  scopes jsonb NOT NULL DEFAULT '["webhook:ingest"]'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  expires_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, key_hash)
);

CREATE TABLE IF NOT EXISTS tenant_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('gemini', 'google_calendar', 'twilio', 'whatsapp', 'retell', 'vapi', 'gmail', 'smtp', 'deepgram', 'elevenlabs', 'other')),
  integration_type text NOT NULL,
  external_account_id text,
  configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Reference to n8n credential or an external secret-manager object.
  secret_ref text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending', 'active', 'error', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider, integration_type, external_account_id)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  operation text NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'succeeded', 'failed')),
  response_reference jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key, operation)
);

CREATE TABLE IF NOT EXISTS agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text,
  phone text,
  role text NOT NULL DEFAULT 'agent' CHECK (role IN ('agent', 'manager', 'admin')),
  calendar_id text,
  specialization jsonb NOT NULL DEFAULT '[]'::jsonb,
  service_areas jsonb NOT NULL DEFAULT '[]'::jsonb,
  availability_configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'on_leave')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  full_name text,
  email text,
  phone text,
  normalized_phone text,
  normalized_email text,
  identity_verification_status text NOT NULL DEFAULT 'unverified' CHECK (identity_verification_status IN ('unverified', 'partial', 'verified')),
  consent_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

CREATE TABLE IF NOT EXISTS leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  source text NOT NULL CHECK (source IN ('website', 'voice', 'whatsapp', 'sms', 'email', 'referral', 'other')),
  intent_category text CHECK (intent_category IN ('HOT', 'MEDIUM', 'COLD')),
  intent_score integer CHECK (intent_score BETWEEN 0 AND 100),
  intent_confidence numeric(5,4) CHECK (intent_confidence BETWEEN 0 AND 1),
  buying_intent text,
  budget_min numeric(14,2) CHECK (budget_min IS NULL OR budget_min >= 0),
  budget_max numeric(14,2) CHECK (budget_max IS NULL OR budget_max >= 0),
  preferred_location text,
  property_type text,
  bedrooms numeric(4,1) CHECK (bedrooms IS NULL OR bedrooms >= 0),
  bathrooms numeric(4,1) CHECK (bathrooms IS NULL OR bathrooms >= 0),
  purchase_timeline text,
  financial_readiness text,
  decision_readiness text,
  requirements jsonb NOT NULL DEFAULT '{}'::jsonb,
  scoring_evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  unknown_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  scoring_version text,
  classification_provisional boolean NOT NULL DEFAULT true,
  assigned_agent_id uuid REFERENCES agents(id) ON DELETE SET NULL,
  lead_status text NOT NULL DEFAULT 'new' CHECK (lead_status IN ('new', 'working', 'qualified', 'appointment_pending', 'appointment_booked', 'nurturing', 'converted', 'lost', 'opted_out', 'archived')),
  last_qualified_at timestamptz,
  last_interaction_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CHECK (budget_max IS NULL OR budget_min IS NULL OR budget_max >= budget_min)
);

CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  channel text NOT NULL CHECK (channel IN ('website', 'voice', 'whatsapp', 'sms', 'email')),
  external_conversation_id text,
  conversation_status text NOT NULL DEFAULT 'ai_active' CHECK (conversation_status IN ('ai_active', 'human_requested', 'human_active', 'waiting_for_customer', 'ai_resumed', 'closed')),
  human_takeover boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound', 'system')),
  channel text NOT NULL CHECK (channel IN ('website', 'voice', 'whatsapp', 'sms', 'email')),
  message_type text NOT NULL DEFAULT 'text',
  message_content text,
  external_message_id text,
  delivery_status text NOT NULL DEFAULT 'received' CHECK (delivery_status IN ('received', 'queued', 'sent', 'delivered', 'read', 'failed', 'undeliverable', 'opted_out')),
  provider_error jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS call_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  provider text NOT NULL CHECK (provider IN ('retell', 'vapi', 'other')),
  provider_call_id text NOT NULL,
  call_status text NOT NULL CHECK (call_status IN ('received', 'ringing', 'completed', 'missed', 'failed', 'transferred', 'escalated')),
  duration integer CHECK (duration IS NULL OR duration >= 0),
  transcript text,
  summary text,
  extracted_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  recording_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider, provider_call_id)
);

CREATE TABLE IF NOT EXISTS properties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_name text NOT NULL,
  external_listing_id text,
  property_type text,
  address text,
  city text,
  state text,
  price numeric(14,2) CHECK (price IS NULL OR price >= 0),
  bedrooms numeric(4,1) CHECK (bedrooms IS NULL OR bedrooms >= 0),
  bathrooms numeric(4,1) CHECK (bathrooms IS NULL OR bathrooms >= 0),
  description text,
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  availability_status text NOT NULL DEFAULT 'available' CHECK (availability_status IN ('available', 'pending', 'sold', 'rented', 'off_market', 'unknown')),
  listing_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

CREATE TABLE IF NOT EXISTS appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  agent_id uuid REFERENCES agents(id) ON DELETE SET NULL,
  calendar_provider text NOT NULL DEFAULT 'google_calendar',
  calendar_event_id text,
  appointment_type text NOT NULL CHECK (appointment_type IN ('phone', 'video', 'in_person')),
  start_time timestamptz NOT NULL,
  end_time timestamptz NOT NULL,
  timezone text NOT NULL,
  status text NOT NULL DEFAULT 'pending_confirmation' CHECK (status IN ('pending_confirmation', 'confirmed', 'cancelled', 'completed', 'no_show', 'rescheduled')),
  booking_source text NOT NULL,
  confirmation_token_hash text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_time > start_time)
);

CREATE TABLE IF NOT EXISTS followup_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  sequence_status text NOT NULL DEFAULT 'active' CHECK (sequence_status IN ('active', 'paused', 'cancelled', 'completed')),
  next_followup_at timestamptz,
  current_step integer NOT NULL DEFAULT 0 CHECK (current_step >= 0),
  channel text NOT NULL CHECK (channel IN ('website', 'whatsapp', 'sms', 'email')),
  pause_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS followup_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  sequence_id uuid NOT NULL REFERENCES followup_sequences(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  scheduled_at timestamptz NOT NULL,
  sent_at timestamptz,
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'sms', 'email')),
  message_content text,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'sending', 'sent', 'delivered', 'failed', 'skipped', 'cancelled')),
  error_message text,
  provider_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS lead_score_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  old_score integer,
  new_score integer NOT NULL CHECK (new_score BETWEEN 0 AND 100),
  old_category text CHECK (old_category IS NULL OR old_category IN ('HOT', 'MEDIUM', 'COLD')),
  new_category text NOT NULL CHECK (new_category IN ('HOT', 'MEDIUM', 'COLD')),
  scoring_evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  unknown_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  reason text,
  scoring_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  actor_type text NOT NULL CHECK (actor_type IN ('system', 'user', 'provider', 'agent', 'customer')),
  actor_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  external_event_id text NOT NULL,
  event_type text NOT NULL,
  processing_status text NOT NULL DEFAULT 'received' CHECK (processing_status IN ('received', 'processing', 'processed', 'duplicate', 'failed', 'dead_letter')),
  payload_hash text NOT NULL,
  payload_reference jsonb NOT NULL DEFAULT '{}'::jsonb,
  correlation_id uuid NOT NULL DEFAULT gen_random_uuid(),
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error_message text,
  UNIQUE (tenant_id, provider, external_event_id)
);

CREATE TABLE IF NOT EXISTS consent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('voice', 'sms', 'whatsapp', 'email', 'website')),
  consent_type text NOT NULL CHECK (consent_type IN ('marketing', 'transactional', 'voice', 'recording')),
  status text NOT NULL CHECK (status IN ('opted_in', 'opted_out', 'unknown')),
  source text NOT NULL,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, customer_id, channel, consent_type)
);

CREATE TABLE IF NOT EXISTS agent_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  agent_id uuid REFERENCES agents(id) ON DELETE SET NULL,
  assignment_type text NOT NULL CHECK (assignment_type IN ('automatic', 'manual', 'reassignment')),
  reason text,
  assigned_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS dead_letter_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  source_type text NOT NULL,
  source_id uuid,
  idempotency_key text,
  payload_reference jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text,
  error_message text NOT NULL,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'retrying', 'resolved', 'discarded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

CREATE TABLE IF NOT EXISTS workflow_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  n8n_execution_id text,
  workflow_name text NOT NULL,
  correlation_id uuid,
  status text NOT NULL CHECK (status IN ('started', 'succeeded', 'failed', 'cancelled')),
  input_reference jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_reference jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_reference jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE TABLE IF NOT EXISTS ai_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  report_type text NOT NULL,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  factual_metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  ai_insights jsonb NOT NULL DEFAULT '[]'::jsonb,
  model text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (period_end > period_start)
);

COMMENT ON COLUMN tenant_integrations.configuration IS 'Non-secret settings only. Store a credential/secret-manager reference in secret_ref.';
COMMENT ON COLUMN webhook_events.payload_reference IS 'Redacted or external reference; do not store raw PII payloads by default.';
COMMENT ON COLUMN leads.intent_score IS 'Deterministic score calculated from customer-provided evidence; never a raw LLM score.';
