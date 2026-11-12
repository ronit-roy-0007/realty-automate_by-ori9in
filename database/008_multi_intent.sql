-- Migration 008: multi-intent lead management.
-- Separates commercial intent (BUY/SELL/RENT/RENT_OUT/INVEST/UNKNOWN)
-- from temperature (HOT/MEDIUM/COLD/PENDING). Preserves existing rows.
-- Safe to re-run.

ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS lead_intent text,
  ADD COLUMN IF NOT EXISTS lead_temperature text,
  ADD COLUMN IF NOT EXISTS estimated_value numeric(14,2),
  ADD COLUMN IF NOT EXISTS expected_selling_price numeric(14,2),
  ADD COLUMN IF NOT EXISTS property_condition text,
  ADD COLUMN IF NOT EXISTS ownership_readiness text,
  ADD COLUMN IF NOT EXISTS expected_rent numeric(14,2),
  ADD COLUMN IF NOT EXISTS availability_date date,
  ADD COLUMN IF NOT EXISTS lease_duration text,
  ADD COLUMN IF NOT EXISTS move_in_date date,
  ADD COLUMN IF NOT EXISTS investment_strategy text,
  ADD COLUMN IF NOT EXISTS investment_horizon text,
  ADD COLUMN IF NOT EXISTS investment_objectives text,
  ADD COLUMN IF NOT EXISTS qualification_progress numeric(5,2) NOT NULL DEFAULT 0;

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_lead_intent_check;
ALTER TABLE leads
  ADD CONSTRAINT leads_lead_intent_check
  CHECK (lead_intent IS NULL OR lead_intent IN ('BUY', 'SELL', 'RENT', 'RENT_OUT', 'INVEST', 'UNKNOWN'));

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_lead_temperature_check;
ALTER TABLE leads
  ADD CONSTRAINT leads_lead_temperature_check
  CHECK (lead_temperature IS NULL OR lead_temperature IN ('HOT', 'MEDIUM', 'COLD', 'PENDING'));

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_estimated_value_check;
ALTER TABLE leads ADD CONSTRAINT leads_estimated_value_check CHECK (estimated_value IS NULL OR estimated_value >= 0);
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_expected_selling_price_check;
ALTER TABLE leads ADD CONSTRAINT leads_expected_selling_price_check CHECK (expected_selling_price IS NULL OR expected_selling_price >= 0);
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_expected_rent_check;
ALTER TABLE leads ADD CONSTRAINT leads_expected_rent_check CHECK (expected_rent IS NULL OR expected_rent >= 0);
ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_qualification_progress_check;
ALTER TABLE leads ADD CONSTRAINT leads_qualification_progress_check CHECK (qualification_progress BETWEEN 0 AND 100);

UPDATE leads SET
  lead_intent = CASE
    WHEN lower(coalesce(buying_intent, '')) IN ('buy', 'buying', 'purchase') THEN 'BUY'
    WHEN lower(coalesce(buying_intent, '')) IN ('sell', 'selling', 'list', 'listing') THEN 'SELL'
    WHEN lower(coalesce(buying_intent, '')) IN ('rent', 'rental', 'tenant') THEN 'RENT'
    WHEN lower(coalesce(buying_intent, '')) IN ('rent_out', 'landlord', 'lease_out') THEN 'RENT_OUT'
    WHEN lower(coalesce(buying_intent, '')) IN ('invest', 'investment', 'investor') THEN 'INVEST'
    ELSE 'UNKNOWN'
  END
WHERE lead_intent IS NULL;

UPDATE leads SET lead_temperature = coalesce(intent_category, 'PENDING')
WHERE lead_temperature IS NULL;

ALTER TABLE leads ALTER COLUMN lead_intent SET DEFAULT 'UNKNOWN';
ALTER TABLE leads ALTER COLUMN lead_temperature SET DEFAULT 'PENDING';

CREATE INDEX IF NOT EXISTS idx_leads_tenant_intent
  ON leads (tenant_id, lead_intent, lead_temperature, lead_status, updated_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_session
  ON customers (tenant_id, (metadata->>'session_id'))
  WHERE metadata->>'session_id' IS NOT NULL AND archived_at IS NULL;

ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS intent_focus jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE followup_sequences
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS timezone text;

ALTER TABLE followup_sequences DROP CONSTRAINT IF EXISTS followup_sequences_attempt_count_check;
ALTER TABLE followup_sequences
  ADD CONSTRAINT followup_sequences_attempt_count_check CHECK (attempt_count >= 0);

CREATE TABLE IF NOT EXISTS conversation_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  channel text NOT NULL CHECK (channel IN ('website', 'voice', 'whatsapp', 'sms', 'email')),
  session_key text NOT NULL,
  known_facts jsonb NOT NULL DEFAULT '{}'::jsonb,
  asked_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, channel, session_key)
);

CREATE INDEX IF NOT EXISTS idx_conversation_sessions_customer
  ON conversation_sessions (tenant_id, customer_id, updated_at DESC);

DO $$
BEGIN
  EXECUTE 'ALTER TABLE conversation_sessions ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE conversation_sessions FORCE ROW LEVEL SECURITY';
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;

DROP POLICY IF EXISTS tenant_isolation ON conversation_sessions;
CREATE POLICY tenant_isolation ON conversation_sessions
  FOR ALL USING (app.can_access_tenant(tenant_id))
  WITH CHECK (app.can_access_tenant(tenant_id));

COMMENT ON COLUMN leads.lead_intent IS 'Commercial intent: BUY, SELL, RENT, RENT_OUT, INVEST, UNKNOWN. Never mixed with temperature.';
COMMENT ON COLUMN leads.lead_temperature IS 'HOT 75-100, MEDIUM 40-74, COLD 0-39, PENDING insufficient evidence. Synced to intent_category for compatibility.';
COMMENT ON COLUMN agents.intent_focus IS 'JSON array of intents this agent handles, e.g. ["BUY","SELL"].';
