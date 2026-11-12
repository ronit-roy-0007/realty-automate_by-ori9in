-- Migration 011: voice session recovery, DNC, inbound vs marketing consent.
-- Safe to re-run. Does not delete customer data.

ALTER TABLE voice_sessions
  ADD COLUMN IF NOT EXISTS stream_sid text,
  ADD COLUMN IF NOT EXISTS from_phone text,
  ADD COLUMN IF NOT EXISTS to_phone text,
  ADD COLUMN IF NOT EXISTS direction text,
  ADD COLUMN IF NOT EXISTS purpose text,
  ADD COLUMN IF NOT EXISTS generation integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS recording_disclosed_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS live_state jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS timezone text;

CREATE TABLE IF NOT EXISTS dnc_numbers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  normalized_phone text NOT NULL,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'opt_out', 'customer_request', 'import')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, normalized_phone)
);

CREATE INDEX IF NOT EXISTS idx_dnc_numbers_phone
  ON dnc_numbers (tenant_id, normalized_phone);

DO $$
BEGIN
  EXECUTE 'ALTER TABLE dnc_numbers ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE dnc_numbers FORCE ROW LEVEL SECURITY';
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

DROP POLICY IF EXISTS tenant_isolation ON dnc_numbers;
CREATE POLICY tenant_isolation ON dnc_numbers
  FOR ALL USING (app.can_access_tenant(tenant_id))
  WITH CHECK (app.can_access_tenant(tenant_id));

ALTER TABLE consent_records DROP CONSTRAINT IF EXISTS consent_records_consent_type_check;
ALTER TABLE consent_records
  ADD CONSTRAINT consent_records_consent_type_check
  CHECK (consent_type IN ('marketing', 'transactional', 'voice', 'recording', 'inbound_inquiry'));

CREATE INDEX IF NOT EXISTS idx_voice_sessions_provider
  ON voice_sessions (tenant_id, provider_call_id);

ALTER TABLE tenant_integrations DROP CONSTRAINT IF EXISTS tenant_integrations_provider_check;
ALTER TABLE tenant_integrations
  ADD CONSTRAINT tenant_integrations_provider_check
  CHECK (provider IN (
    'gemini', 'google_calendar', 'twilio', 'whatsapp', 'retell', 'vapi',
    'gmail', 'smtp', 'deepgram', 'elevenlabs', 'other'
  ));

COMMENT ON TABLE dnc_numbers IS 'Per-tenant do-not-call numbers. Inbound inquiry consent never writes marketing consent.';
COMMENT ON COLUMN voice_sessions.live_state IS 'Recoverable receptionist state for multi-instance failover.';
