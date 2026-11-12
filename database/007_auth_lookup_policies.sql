-- Migration 007: allow trusted backend identity/provider lookups before tenant
-- context is established. FORCE RLS otherwise blocks login, session validation
-- and inbound webhook tenant resolution.
-- Safe to re-run.

DROP POLICY IF EXISTS tenant_membership_isolation ON tenant_memberships;
CREATE POLICY tenant_membership_select ON tenant_memberships
  FOR SELECT
  USING (
    app.is_backend_role()
    OR (tenant_id = app.current_tenant_id() AND user_id = app.current_user_id())
  );
DROP POLICY IF EXISTS tenant_membership_write ON tenant_memberships;
CREATE POLICY tenant_membership_write ON tenant_memberships
  FOR INSERT
  WITH CHECK (app.is_backend_role() AND tenant_id = COALESCE(app.current_tenant_id(), tenant_id));
DROP POLICY IF EXISTS tenant_membership_update ON tenant_memberships;
CREATE POLICY tenant_membership_update ON tenant_memberships
  FOR UPDATE
  USING (app.is_backend_role())
  WITH CHECK (app.is_backend_role());

DROP POLICY IF EXISTS tenant_api_key_backend_only ON tenant_api_keys;
CREATE POLICY tenant_api_key_backend_select ON tenant_api_keys
  FOR SELECT
  USING (app.is_backend_role());
CREATE POLICY tenant_api_key_backend_write ON tenant_api_keys
  FOR ALL
  USING (app.is_backend_role() AND (app.current_tenant_id() IS NULL OR tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_backend_role());

DROP POLICY IF EXISTS tenant_integration_backend_only ON tenant_integrations;
CREATE POLICY tenant_integration_backend_select ON tenant_integrations
  FOR SELECT
  USING (app.is_backend_role());
CREATE POLICY tenant_integration_backend_write ON tenant_integrations
  FOR ALL
  USING (app.is_backend_role() AND (app.current_tenant_id() IS NULL OR tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_backend_role());

DROP POLICY IF EXISTS session_tokens_backend_only ON session_tokens;
CREATE POLICY session_tokens_backend_select ON session_tokens
  FOR SELECT
  USING (app.is_backend_role());
CREATE POLICY session_tokens_backend_write ON session_tokens
  FOR ALL
  USING (app.is_backend_role() AND (app.current_tenant_id() IS NULL OR tenant_id = app.current_tenant_id()))
  WITH CHECK (app.is_backend_role());

COMMENT ON POLICY tenant_api_key_backend_select ON tenant_api_keys IS 'Backend may resolve a hashed API key before app.tenant_id is set.';
COMMENT ON POLICY tenant_integration_backend_select ON tenant_integrations IS 'Backend may resolve a provider account to a tenant before app.tenant_id is set.';
COMMENT ON POLICY session_tokens_backend_select ON session_tokens IS 'Backend may validate a session token before app.tenant_id is set.';
