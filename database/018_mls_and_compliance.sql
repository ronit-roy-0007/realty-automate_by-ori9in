-- Migration 018: US MLS property attributes & NAR Settlement compliance fields.
-- Safe forward-only migration. Does not drop or delete existing data.

-- 1. MLS attributes on properties for IDX display compliance
ALTER TABLE properties
  ADD COLUMN IF NOT EXISTS square_feet numeric CHECK (square_feet IS NULL OR square_feet >= 0),
  ADD COLUMN IF NOT EXISTS year_built integer CHECK (year_built IS NULL OR (year_built >= 1800 AND year_built <= 2100)),
  ADD COLUMN IF NOT EXISTS hoa_fee numeric CHECK (hoa_fee IS NULL OR hoa_fee >= 0),
  ADD COLUMN IF NOT EXISTS lot_size_acres numeric CHECK (lot_size_acres IS NULL OR lot_size_acres >= 0),
  ADD COLUMN IF NOT EXISTS mls_id text,
  ADD COLUMN IF NOT EXISTS listing_broker_name text;

CREATE INDEX IF NOT EXISTS idx_properties_mls_id
  ON properties (tenant_id, mls_id)
  WHERE archived_at IS NULL AND mls_id IS NOT NULL;

-- 2. NAR Settlement showing compliance fields on appointments
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS appointment_category text NOT NULL DEFAULT 'consultation'
  CHECK (appointment_category IN ('consultation', 'showing', 'valuation', 'strategy')),
  ADD COLUMN IF NOT EXISTS buyer_agreement_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS buyer_agreement_signed boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_appointments_category
  ON appointments (tenant_id, appointment_category);

COMMENT ON COLUMN properties.listing_broker_name IS 'Mandatory listing brokerage attribution under US IDX/RESO rules';
COMMENT ON COLUMN appointments.buyer_agreement_required IS 'NAR settlement compliance: in-person and live virtual showings require an executed buyer representation agreement';
