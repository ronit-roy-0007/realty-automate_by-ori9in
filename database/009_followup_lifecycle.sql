-- Migration 009: follow-up delivery lifecycle, processing lock, and schema tracking helpers.
-- Safe to re-run. Does not delete customer data.

ALTER TABLE followup_logs DROP CONSTRAINT IF EXISTS followup_logs_status_check;
ALTER TABLE followup_logs
  ADD CONSTRAINT followup_logs_status_check
  CHECK (status IN (
    'scheduled',
    'pending',
    'processing',
    'queued',
    'sending',
    'sent',
    'delivered',
    'failed',
    'skipped',
    'cancelled'
  ));

ALTER TABLE followup_sequences
  ADD COLUMN IF NOT EXISTS processing_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_provider_status text;

ALTER TABLE followup_sequences DROP CONSTRAINT IF EXISTS followup_sequences_last_provider_status_check;
ALTER TABLE followup_sequences
  ADD CONSTRAINT followup_sequences_last_provider_status_check
  CHECK (last_provider_status IS NULL OR last_provider_status IN (
    'pending', 'processing', 'queued', 'sent', 'failed', 'skipped', 'cancelled'
  ));

CREATE INDEX IF NOT EXISTS idx_followup_logs_provider
  ON followup_logs (tenant_id, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_followup_sequences_processing
  ON followup_sequences (tenant_id, sequence_status, processing_started_at)
  WHERE processing_started_at IS NOT NULL;

ALTER TABLE call_records DROP CONSTRAINT IF EXISTS call_records_provider_check;
ALTER TABLE call_records
  ADD CONSTRAINT call_records_provider_check
  CHECK (provider IN ('retell', 'vapi', 'twilio', 'other'));

COMMENT ON COLUMN followup_logs.status IS 'PENDING/PROCESSING/QUEUED/SENT/FAILED/SKIPPED/CANCELLED. QUEUED means accepted by adapter but not delivered; never treat as SENT.';
