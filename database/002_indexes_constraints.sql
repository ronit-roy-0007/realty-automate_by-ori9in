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
      WHEN 'assigned_agent_id' THEN 'agents'
      WHEN 'listing_agent_id' THEN 'agents'
      WHEN 'conversation_id' THEN 'conversations'
      WHEN 'sequence_id' THEN 'followup_sequences'
      WHEN 'property_id' THEN 'properties'
      WHEN 'appointment_id' THEN 'appointments'
      WHEN 'call_record_id' THEN 'call_records'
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
