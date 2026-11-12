-- Migration 006: dashboard auth, property images, PENDING classification,
-- receptionist settings, encrypted per-install credential vault.
-- Single-agency installation still uses tenant_id for data isolation.
-- Safe to re-run.

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_intent_category_check;
ALTER TABLE leads
  ADD CONSTRAINT leads_intent_category_check
  CHECK (intent_category IS NULL OR intent_category IN ('HOT', 'MEDIUM', 'COLD', 'PENDING'));

ALTER TABLE leads
  ALTER COLUMN intent_category SET DEFAULT 'PENDING';

ALTER TABLE lead_score_history DROP CONSTRAINT IF EXISTS lead_score_history_old_category_check;
ALTER TABLE lead_score_history
  ADD CONSTRAINT lead_score_history_old_category_check
  CHECK (old_category IS NULL OR old_category IN ('HOT', 'MEDIUM', 'COLD', 'PENDING'));

ALTER TABLE lead_score_history DROP CONSTRAINT IF EXISTS lead_score_history_new_category_check;
ALTER TABLE lead_score_history
  ADD CONSTRAINT lead_score_history_new_category_check
  CHECK (new_category IN ('HOT', 'MEDIUM', 'COLD', 'PENDING'));

ALTER TABLE properties
  ADD COLUMN IF NOT EXISTS postal_code text,
  ADD COLUMN IF NOT EXISTS country text,
  ADD COLUMN IF NOT EXISTS latitude numeric(10,7),
  ADD COLUMN IF NOT EXISTS longitude numeric(10,7),
  ADD COLUMN IF NOT EXISTS square_feet numeric(12,2) CHECK (square_feet IS NULL OR square_feet >= 0),
  ADD COLUMN IF NOT EXISTS year_built integer CHECK (year_built IS NULL OR year_built BETWEEN 1800 AND 2100),
  ADD COLUMN IF NOT EXISTS listing_agent_id uuid REFERENCES agents(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  normalized_email text NOT NULL,
  password_hash text NOT NULL,
  full_name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'invited')),
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (normalized_email)
);

ALTER TABLE tenant_memberships
  DROP CONSTRAINT IF EXISTS tenant_memberships_user_id_fkey;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'tenant_memberships_user_id_users_fkey'
  ) THEN
    ALTER TABLE tenant_memberships
      ADD CONSTRAINT tenant_memberships_user_id_users_fkey
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS property_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  property_id uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  storage_path text NOT NULL,
  original_filename text,
  content_type text,
  byte_size integer CHECK (byte_size IS NULL OR byte_size >= 0),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_property_images_property
  ON property_images (tenant_id, property_id, sort_order);

CREATE TABLE IF NOT EXISTS credential_vault (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  provider text NOT NULL,
  encrypted_payload text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider)
);

CREATE TABLE IF NOT EXISTS session_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_session_tokens_hash ON session_tokens (token_hash) WHERE revoked_at IS NULL;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS assigned_agent_id uuid REFERENCES agents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS last_message_at timestamptz,
  ADD COLUMN IF NOT EXISTS unread_count integer NOT NULL DEFAULT 0 CHECK (unread_count >= 0);

CREATE INDEX IF NOT EXISTS idx_conversations_inbox
  ON conversations (tenant_id, last_message_at DESC NULLS LAST);

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['users', 'property_images', 'credential_vault', 'session_tokens'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
  END LOOP;
END $$;

DROP POLICY IF EXISTS tenant_isolation ON property_images;
CREATE POLICY tenant_isolation ON property_images
  FOR ALL USING (app.can_access_tenant(tenant_id))
  WITH CHECK (app.can_access_tenant(tenant_id));

DROP POLICY IF EXISTS credential_vault_backend_only ON credential_vault;
CREATE POLICY credential_vault_backend_only ON credential_vault
  FOR ALL
  USING (app.is_backend_role() AND tenant_id = app.current_tenant_id())
  WITH CHECK (app.is_backend_role() AND tenant_id = app.current_tenant_id());

DROP POLICY IF EXISTS session_tokens_backend_only ON session_tokens;
CREATE POLICY session_tokens_backend_only ON session_tokens
  FOR ALL
  USING (app.is_backend_role() AND tenant_id = app.current_tenant_id())
  WITH CHECK (app.is_backend_role() AND tenant_id = app.current_tenant_id());

DROP POLICY IF EXISTS users_self_or_backend ON users;
CREATE POLICY users_self_or_backend ON users
  FOR ALL
  USING (
    app.is_backend_role()
    OR id = app.current_user_id()
  )
  WITH CHECK (app.is_backend_role() OR id = app.current_user_id());

COMMENT ON TABLE credential_vault IS 'Per-installation encrypted secrets. Not a multi-tenant SaaS credential hub.';
COMMENT ON COLUMN leads.intent_category IS 'HOT/MEDIUM/COLD from deterministic scoring; PENDING when evidence is insufficient or qualification failed.';
