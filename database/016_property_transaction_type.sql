-- Migration 016: add transaction_type to properties for robust buy/rent inventory matching.
-- Safe forward-only migration. Does not drop or delete existing data.

ALTER TABLE properties
  ADD COLUMN IF NOT EXISTS transaction_type text NOT NULL DEFAULT 'for_sale'
  CHECK (transaction_type IN ('for_sale', 'for_rent', 'both', 'sale', 'rent'));

-- Backfill existing rental properties based on name or price
UPDATE properties
  SET transaction_type = 'for_rent'
  WHERE property_name ILIKE '%rental%' OR price < 15000;

CREATE INDEX IF NOT EXISTS idx_properties_transaction_type
  ON properties (tenant_id, transaction_type, availability_status)
  WHERE archived_at IS NULL;
