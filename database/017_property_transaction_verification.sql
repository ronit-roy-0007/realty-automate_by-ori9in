-- Migration 017: distinguish verified transaction classifications from legacy guesses.
-- Existing rows remain unverified until an agency explicitly confirms sale/rent status.
ALTER TABLE properties
  ADD COLUMN IF NOT EXISTS transaction_type_verified boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_properties_verified_transaction
  ON properties (tenant_id, transaction_type, availability_status)
  WHERE archived_at IS NULL AND transaction_type_verified = true;
