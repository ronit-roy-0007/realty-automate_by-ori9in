-- Migration 013: treat Docker DATABASE_USER=aether as a trusted backend role,
-- and apply FORCE RLS to voice tables added after 003.
-- Safe to re-run. Does not delete customer data.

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

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['voice_sessions', 'outbound_call_jobs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL USING (app.can_access_tenant(tenant_id)) WITH CHECK (app.can_access_tenant(tenant_id))',
      table_name
    );
  END LOOP;
END;
$$;

COMMENT ON FUNCTION app.is_backend_role() IS 'True for the API/n8n login roles including Docker DATABASE_USER=aether. JWT end-users are not backend.';
COMMENT ON FUNCTION app.current_tenant_id() IS 'Derives tenant from verified JWT claims; app.tenant_id is accepted only for trusted backend roles (n8n_app, postgres, service_role, aether, superuser).';
