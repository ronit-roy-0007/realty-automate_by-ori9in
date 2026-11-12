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

COMMENT ON FUNCTION app.current_tenant_id() IS 'Derives tenant from verified JWT claims; app.tenant_id is accepted only for trusted backend roles (n8n_app, postgres, service_role, aether, superuser).';
COMMENT ON FUNCTION app.is_backend_role() IS 'True for the API/n8n login roles including Docker DATABASE_USER=aether. JWT end-users are not backend.';
COMMENT ON FUNCTION app.can_access_tenant(uuid) IS 'RLS helper: active membership or trusted backend access, always constrained to one tenant.';
