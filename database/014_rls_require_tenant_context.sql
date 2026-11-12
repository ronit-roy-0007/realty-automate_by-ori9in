-- Migration 014: require app.tenant_id before backend RLS access.
--
-- app.can_access_tenant() used `candidate <> app.current_tenant_id()`.
-- In SQL, `uuid <> NULL` is NULL, so a backend role (including Docker
-- DATABASE_USER=aether) with no tenant context could SELECT every tenant's
-- customers/leads under FORCE RLS.
--
-- Queue tables keep a backend scan policy so follow-up and outbound workers
-- can list due jobs, then continue inside withTenant().
-- Safe to re-run. Does not delete customer data.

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

DROP POLICY IF EXISTS backend_queue_scan ON followup_sequences;
CREATE POLICY backend_queue_scan ON followup_sequences
  FOR SELECT
  USING (app.is_backend_role());

DROP POLICY IF EXISTS backend_queue_unlock ON followup_sequences;
CREATE POLICY backend_queue_unlock ON followup_sequences
  FOR UPDATE
  USING (app.is_backend_role())
  WITH CHECK (app.is_backend_role());

DROP POLICY IF EXISTS backend_queue_scan ON followup_logs;
CREATE POLICY backend_queue_scan ON followup_logs
  FOR SELECT
  USING (app.is_backend_role());

DROP POLICY IF EXISTS backend_queue_scan ON outbound_call_jobs;
CREATE POLICY backend_queue_scan ON outbound_call_jobs
  FOR SELECT
  USING (app.is_backend_role());

COMMENT ON FUNCTION app.can_access_tenant(uuid) IS 'RLS helper: active membership or trusted backend access, always constrained to one tenant. Returns false when app.tenant_id is unset so FORCE RLS cannot leak cross-tenant rows.';
