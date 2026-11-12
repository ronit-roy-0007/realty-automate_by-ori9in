WITH tenant_context AS MATERIALIZED (
  SELECT set_config('app.tenant_id', $1, true) AS configured_tenant
), facts AS (
  SELECT $3::jsonb AS v
)
UPDATE leads SET
  buying_intent = COALESCE(NULLIF(facts.v->>'buying_intent', ''), buying_intent),
  lead_intent = CASE
    WHEN NULLIF(facts.v->>'lead_intent', '') IN ('BUY', 'SELL', 'RENT', 'RENT_OUT', 'INVEST') THEN facts.v->>'lead_intent'
    ELSE lead_intent
  END,
  budget_min = COALESCE(NULLIF(facts.v->>'budget_min', '')::numeric, budget_min),
  budget_max = COALESCE(NULLIF(facts.v->>'budget_max', '')::numeric, budget_max),
  preferred_location = COALESCE(NULLIF(facts.v->>'preferred_location', ''), preferred_location),
  property_type = COALESCE(NULLIF(facts.v->>'property_type', ''), property_type),
  bedrooms = COALESCE(NULLIF(facts.v->>'bedrooms', '')::numeric, bedrooms),
  bathrooms = COALESCE(NULLIF(facts.v->>'bathrooms', '')::numeric, bathrooms),
  purchase_timeline = COALESCE(NULLIF(facts.v->>'purchase_timeline', ''), purchase_timeline),
  updated_at = now()
FROM facts, tenant_context
WHERE leads.tenant_id = $1::uuid AND leads.id = $2::uuid
RETURNING leads.id AS lead_id, leads.tenant_id, leads.buying_intent, leads.lead_intent,
  leads.budget_min, leads.budget_max, leads.preferred_location, leads.property_type,
  leads.bedrooms, leads.bathrooms, leads.purchase_timeline, leads.qualification_status;
