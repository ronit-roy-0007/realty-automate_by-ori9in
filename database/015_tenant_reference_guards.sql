-- Migration 015: expand same-tenant reference guards onto tables added after 002.
-- Safe to re-run. Does not delete customer data.
-- Fresh installs already receive 002 triggers on the original tables; this file
-- replaces the function (idempotent) and attaches triggers to later tables.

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
    'agent_assignments', 'property_images', 'conversation_sessions',
    'voice_sessions', 'outbound_call_jobs'
  ] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NULL THEN
      CONTINUE;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS assert_same_tenant_%I ON %I', table_name, table_name);
    EXECUTE format(
      'CREATE TRIGGER assert_same_tenant_%I BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION app_assert_same_tenant_reference()',
      table_name, table_name
    );
  END LOOP;
END;
$$;

COMMENT ON FUNCTION app_assert_same_tenant_reference() IS
  'Rejects INSERT/UPDATE that mix tenant-scoped foreign keys across tenants or point at missing rows. NULL references are allowed.';
