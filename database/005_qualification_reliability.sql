-- Migration 005: qualification reliability and retry state.
-- Safe to apply after migrations 001-004 and safe to re-run.

ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS qualification_status text NOT NULL DEFAULT 'pending'
    CHECK (qualification_status IN ('pending', 'completed', 'pending_retry', 'failed')),
  ADD COLUMN IF NOT EXISTS qualification_error text,
  ADD COLUMN IF NOT EXISTS qualification_attempts integer NOT NULL DEFAULT 0
    CHECK (qualification_attempts >= 0),
  ADD COLUMN IF NOT EXISTS qualification_next_retry_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_leads_qualification_retry
  ON leads (qualification_status, qualification_next_retry_at)
  WHERE qualification_status = 'pending_retry';

COMMENT ON COLUMN leads.qualification_status IS 'AI qualification processing state; lead capture must succeed independently of AI provider availability.';
COMMENT ON COLUMN leads.qualification_error IS 'Truncated provider or parsing error for operational retry; never store API keys or authorization headers.';
