-- SOURCE: database\001_initial_schema.sql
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

-- SOURCE: database\002_indexes_constraints.sql
-- Migration 002: indexes, update timestamps, tenant reference guards and
-- database-level idempotency/race-condition protections.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE INDEX IF NOT EXISTS idx_tenant_memberships_user ON tenant_memberships (user_id, status);
CREATE INDEX IF NOT EXISTS idx_tenant_api_keys_active ON tenant_api_keys (key_prefix, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_integrations_lookup ON tenant_integrations (tenant_id, provider, integration_type, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_integrations_without_external
  ON tenant_integrations (tenant_id, provider, integration_type)
  WHERE external_account_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_idempotency_expiry ON idempotency_keys (tenant_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_agents_assignment ON agents (tenant_id, status, role);
CREATE INDEX IF NOT EXISTS idx_customers_tenant_updated ON customers (tenant_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_tenant_category ON leads (tenant_id, intent_category, lead_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_tenant_agent ON leads (tenant_id, assigned_agent_id, lead_status);
CREATE INDEX IF NOT EXISTS idx_leads_customer ON leads (tenant_id, customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_customer ON conversations (tenant_id, customer_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages (tenant_id, conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_calls_customer ON call_records (tenant_id, customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_properties_search ON properties (tenant_id, availability_status, city, property_type, price);
CREATE INDEX IF NOT EXISTS idx_appointments_due ON appointments (tenant_id, start_time, status);
CREATE INDEX IF NOT EXISTS idx_followups_due ON followup_sequences (tenant_id, sequence_status, next_followup_at);
CREATE INDEX IF NOT EXISTS idx_followup_logs_due ON followup_logs (tenant_id, status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_score_history_lead ON lead_score_history (tenant_id, lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs (tenant_id, entity_type, entity_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_processing ON webhook_events (tenant_id, processing_status, received_at);
CREATE INDEX IF NOT EXISTS idx_consent_lookup ON consent_records (tenant_id, customer_id, channel, consent_type, status);
CREATE INDEX IF NOT EXISTS idx_assignments_lead ON agent_assignments (tenant_id, lead_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dead_letters_open ON dead_letter_events (tenant_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_workflow_executions ON workflow_executions (tenant_id, status, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_period ON ai_reports (tenant_id, report_type, period_end DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_phone
  ON customers (tenant_id, normalized_phone)
  WHERE normalized_phone IS NOT NULL AND archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_email
  ON customers (tenant_id, normalized_email)
  WHERE normalized_email IS NOT NULL AND archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_conversations_external
  ON conversations (tenant_id, channel, external_conversation_id)
  WHERE external_conversation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_messages_external
  ON messages (tenant_id, channel, external_message_id)
  WHERE external_message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_properties_external
  ON properties (tenant_id, external_listing_id)
  WHERE external_listing_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_appointments_calendar_event
  ON appointments (tenant_id, calendar_provider, calendar_event_id)
  WHERE calendar_event_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_followup_per_lead_channel
  ON followup_sequences (tenant_id, lead_id, channel)
  WHERE sequence_status IN ('active', 'paused');

ALTER TABLE appointments
  DROP CONSTRAINT IF EXISTS appointments_no_overlapping_active_slot;
ALTER TABLE appointments
  ADD CONSTRAINT appointments_no_overlapping_active_slot
  EXCLUDE USING gist (
    tenant_id WITH =,
    agent_id WITH =,
    tstzrange(start_time, end_time, '[)') WITH &&
  ) WHERE (status IN ('pending_confirmation', 'confirmed'));

CREATE OR REPLACE FUNCTION app_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'tenants', 'tenant_memberships', 'tenant_integrations', 'idempotency_keys', 'agents', 'customers',
    'leads', 'conversations', 'call_records', 'properties', 'appointments',
    'followup_sequences'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', 'set_updated_at_' || table_name, table_name);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION app_set_updated_at()',
      'set_updated_at_' || table_name, table_name
    );
  END LOOP;
END;
$$;

-- A trusted backend can still accidentally mix a lead from one tenant with a
-- customer/agent/conversation from another. Reject that class of bug at the
-- database boundary in addition to RLS.
CREATE OR REPLACE FUNCTION app_assert_same_tenant_reference()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  field_name text;
  reference_id uuid;
  reference_tenant uuid;
  reference_table text;
BEGIN
  FOR field_name IN SELECT jsonb_object_keys(to_jsonb(NEW)) LOOP
    reference_table := CASE field_name
      WHEN 'customer_id' THEN 'customers'
      WHEN 'lead_id' THEN 'leads'
      WHEN 'agent_id' THEN 'agents'
      WHEN 'conversation_id' THEN 'conversations'
      WHEN 'sequence_id' THEN 'followup_sequences'
      ELSE NULL
    END;
    IF reference_table IS NULL THEN
      CONTINUE;
    END IF;

    reference_id := NULLIF(to_jsonb(NEW)->>field_name, '')::uuid;
    IF reference_id IS NULL THEN
      CONTINUE;
    END IF;

    EXECUTE format('SELECT tenant_id FROM %I WHERE id = $1', reference_table)
      INTO reference_tenant USING reference_id;
    IF reference_tenant IS NULL THEN
      RAISE EXCEPTION 'Referenced % with id % was not found', field_name, reference_id
        USING ERRCODE = '23503';
    END IF;
    IF reference_tenant <> NEW.tenant_id THEN
      RAISE EXCEPTION 'Tenant mismatch for % on %', field_name, TG_TABLE_NAME
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'leads', 'conversations', 'messages', 'call_records', 'appointments',
    'followup_sequences', 'followup_logs', 'lead_score_history', 'consent_records',
    'agent_assignments'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS assert_same_tenant_%I ON %I', table_name, table_name);
    EXECUTE format(
      'CREATE TRIGGER assert_same_tenant_%I BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION app_assert_same_tenant_reference()',
      table_name, table_name
    );
  END LOOP;
END;
$$;

-- SOURCE: database\003_rls_policies.sql
-- Migration 003: Supabase/PostgreSQL Row Level Security.
--
-- The trusted n8n database role should be named n8n_app in production and
-- should receive only the required database grants. Supabase service_role is
-- intentionally server-side only and bypasses RLS by platform design.
-- Docker production Compose uses DATABASE_USER=aether; that login must be a
-- backend role so FORCE RLS does not block the API.

CREATE OR REPLACE FUNCTION app.is_backend_role()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT session_user IN ('n8n_app', 'postgres', 'service_role', 'aether')
      OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = session_user AND rolsuper);
$$;

CREATE OR REPLACE FUNCTION app.current_tenant_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  claims jsonb;
  candidate text;
BEGIN
  BEGIN
    claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
    candidate := NULLIF(claims ->> 'tenant_id', '');
  EXCEPTION WHEN OTHERS THEN
    candidate := NULL;
  END;

  IF candidate IS NULL AND app.is_backend_role() THEN
    candidate := NULLIF(current_setting('app.tenant_id', true), '');
  END IF;

  IF candidate IS NULL OR candidate !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN candidate::uuid;
END;
$$;

CREATE OR REPLACE FUNCTION app.current_user_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  claims jsonb;
  candidate text;
BEGIN
  BEGIN
    claims := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb;
    candidate := NULLIF(claims ->> 'sub', '');
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;
  IF candidate IS NULL OR candidate !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN candidate::uuid;
END;
$$;

CREATE OR REPLACE FUNCTION app.can_access_tenant(candidate_tenant_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF candidate_tenant_id IS NULL OR app.current_tenant_id() IS NULL THEN
    RETURN false;
  END IF;
  IF candidate_tenant_id <> app.current_tenant_id() THEN
    RETURN false;
  END IF;
  IF app.is_backend_role() THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM tenant_memberships tm
    WHERE tm.tenant_id = candidate_tenant_id
      AND tm.user_id = app.current_user_id()
      AND tm.status = 'active'
  );
END;
$$;

CREATE OR REPLACE FUNCTION app.can_manage_tenant(candidate_tenant_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF app.is_backend_role() THEN
    RETURN candidate_tenant_id = app.current_tenant_id();
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM tenant_memberships tm
    WHERE tm.tenant_id = candidate_tenant_id
      AND tm.user_id = app.current_user_id()
      AND tm.status = 'active'
      AND tm.role IN ('owner', 'admin', 'manager')
  );
END;
$$;

-- All business tables are protected. FORCE also protects against accidental
-- access by the table owner; an explicitly privileged service role can still
-- be used for migrations and controlled server-side operations.
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'tenants', 'tenant_memberships', 'tenant_api_keys', 'tenant_integrations', 'idempotency_keys',
    'agents', 'customers', 'leads', 'conversations', 'messages', 'call_records',
    'properties', 'appointments', 'followup_sequences', 'followup_logs',
    'lead_score_history', 'audit_logs', 'webhook_events', 'consent_records',
    'agent_assignments', 'dead_letter_events', 'workflow_executions', 'ai_reports'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;
END;
$$;

-- General tenant-scoped data access for an authenticated member or trusted
-- backend. Sensitive integration/key rows get narrower policies below.
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'idempotency_keys', 'agents', 'customers', 'leads', 'conversations', 'messages',
    'call_records', 'properties', 'appointments', 'followup_sequences',
    'followup_logs', 'lead_score_history', 'audit_logs', 'webhook_events',
    'consent_records', 'agent_assignments', 'dead_letter_events',
    'workflow_executions', 'ai_reports'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL USING (app.can_access_tenant(tenant_id)) WITH CHECK (app.can_access_tenant(tenant_id))',
      table_name
    );
  END LOOP;
END;
$$;

DROP POLICY IF EXISTS tenant_self_isolation ON tenants;
CREATE POLICY tenant_self_isolation ON tenants
  FOR ALL
  USING (app.can_access_tenant(id))
  WITH CHECK (app.is_backend_role() AND id = app.current_tenant_id());

DROP POLICY IF EXISTS tenant_membership_isolation ON tenant_memberships;
CREATE POLICY tenant_membership_isolation ON tenant_memberships
  FOR ALL
  USING (
    tenant_id = app.current_tenant_id()
    AND (app.is_backend_role() OR user_id = app.current_user_id())
  )
  WITH CHECK (
    tenant_id = app.current_tenant_id()
    AND (app.is_backend_role() OR user_id = app.current_user_id())
  );

DROP POLICY IF EXISTS tenant_api_key_backend_only ON tenant_api_keys;
CREATE POLICY tenant_api_key_backend_only ON tenant_api_keys
  FOR ALL
  USING (app.is_backend_role() AND tenant_id = app.current_tenant_id())
  WITH CHECK (app.is_backend_role() AND tenant_id = app.current_tenant_id());

DROP POLICY IF EXISTS tenant_integration_backend_only ON tenant_integrations;
CREATE POLICY tenant_integration_backend_only ON tenant_integrations
  FOR ALL
  USING (app.is_backend_role() AND tenant_id = app.current_tenant_id())
  WITH CHECK (app.is_backend_role() AND tenant_id = app.current_tenant_id());

COMMENT ON FUNCTION app.current_tenant_id() IS 'Derives tenant from verified JWT claims; app.tenant_id is accepted only for trusted backend roles.';
COMMENT ON FUNCTION app.can_access_tenant(uuid) IS 'RLS helper: active membership or trusted backend access, always constrained to one tenant.';

-- SOURCE: database\004_seed_demo_data.sql
-- Migration 004: optional non-secret demo data for local testing only.
-- Do not run against a production tenant database.

SELECT set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

INSERT INTO tenants (id, name, business_email, timezone, business_phone, configuration)
VALUES (
  '00000000-0000-4000-8000-000000000001',
  'Demo Dallas Realty',
  'demo@example.invalid',
  'America/Chicago',
  '+12145550100',
  '{"followup":{"quiet_hours_start":"20:00","quiet_hours_end":"08:00"},"scoring_version":"v1"}'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO agents (id, tenant_id, name, email, phone, role, calendar_id, specialization, service_areas)
VALUES (
  '00000000-0000-4000-8000-000000000010',
  '00000000-0000-4000-8000-000000000001',
  'Demo Agent',
  'agent@example.invalid',
  '+12145550101',
  'agent',
  'demo-calendar@example.invalid',
  '["single_family","first_time_buyer"]'::jsonb,
  '["Dallas","Plano","Irving"]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO properties (id, tenant_id, property_name, external_listing_id, property_type, address, city, state, price, bedrooms, bathrooms, description, features, availability_status, listing_url)
VALUES (
  '00000000-0000-4000-8000-000000000020',
  '00000000-0000-4000-8000-000000000001',
  'Demo Family Home',
  'DEMO-001',
  'single_family',
  '100 Example Street',
  'Dallas',
  'TX',
  425000,
  3,
  2,
  'Demo listing for local workflow tests only.',
  '["garage","yard"]'::jsonb,
  'available',
  'https://example.invalid/demo-listing'
)
ON CONFLICT (id) DO NOTHING;

