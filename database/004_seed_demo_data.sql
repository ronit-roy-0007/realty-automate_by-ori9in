-- Migration 004: optional non-secret demo data for local testing only.
-- Do not run against a production tenant database.

SELECT set_config('app.tenant_id', '00000000-0000-4000-8000-000000000001', true);

INSERT INTO tenants (id, name, business_email, timezone, business_phone, configuration)
VALUES (
  '00000000-0000-4000-8000-000000000001',
  'Demo Dallas Realty',
  'demo@example.invalid',
  'America/Chicago',
  '+12145550100',
  '{"followup":{"quiet_hours_start":"20:00","quiet_hours_end":"08:00"},"scoring_version":"v1"}'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO agents (id, tenant_id, name, email, phone, role, calendar_id, specialization, service_areas)
VALUES (
  '00000000-0000-4000-8000-000000000010',
  '00000000-0000-4000-8000-000000000001',
  'Demo Agent',
  'agent@example.invalid',
  '+12145550101',
  'agent',
  'demo-calendar@example.invalid',
  '["single_family","first_time_buyer"]'::jsonb,
  '["Dallas","Plano","Irving"]'::jsonb
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO properties (id, tenant_id, property_name, external_listing_id, property_type, address, city, state, price, bedrooms, bathrooms, description, features, availability_status, listing_url)
VALUES (
  '00000000-0000-4000-8000-000000000020',
  '00000000-0000-4000-8000-000000000001',
  'Demo Family Home',
  'DEMO-001',
  'single_family',
  '100 Example Street',
  'Dallas',
  'TX',
  425000,
  3,
  2,
  'Demo listing for local workflow tests only.',
  '["garage","yard"]'::jsonb,
  'available',
  'https://example.invalid/demo-listing'
)
ON CONFLICT (id) DO NOTHING;
