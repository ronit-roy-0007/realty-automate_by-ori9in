-- Migration 010: real-time voice receptionist, outbound TCPA, call CRM fields.
-- Safe to re-run. Does not delete customer data.

ALTER TABLE call_records
  ADD COLUMN IF NOT EXISTS conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_agent_id uuid REFERENCES agents(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS direction text,
  ADD COLUMN IF NOT EXISTS from_phone text,
  ADD COLUMN IF NOT EXISTS to_phone text,
  ADD COLUMN IF NOT EXISTS outcome text,
  ADD COLUMN IF NOT EXISTS purpose text,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS ended_at timestamptz,
  ADD COLUMN IF NOT EXISTS usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS consent_source text;

ALTER TABLE call_records DROP CONSTRAINT IF EXISTS call_records_direction_check;
ALTER TABLE call_records
  ADD CONSTRAINT call_records_direction_check
  CHECK (direction IS NULL OR direction IN ('inbound', 'outbound'));

ALTER TABLE call_records DROP CONSTRAINT IF EXISTS call_records_outcome_check;
ALTER TABLE call_records
  ADD CONSTRAINT call_records_outcome_check
  CHECK (outcome IS NULL OR outcome IN (
    'completed', 'transferred', 'voicemail', 'no_answer', 'busy', 'failed',
    'opted_out', 'callback_scheduled', 'appointment_booked', 'escalated', 'hangup'
  ));

ALTER TABLE call_records DROP CONSTRAINT IF EXISTS call_records_call_status_check;
ALTER TABLE call_records
  ADD CONSTRAINT call_records_call_status_check
  CHECK (call_status IN (
    'queued', 'initiated', 'received', 'ringing', 'in_progress', 'completed',
    'missed', 'no_answer', 'busy', 'failed', 'transferred', 'escalated', 'voicemail', 'canceled'
  ));

ALTER TABLE call_records DROP CONSTRAINT IF EXISTS call_records_purpose_check;
ALTER TABLE call_records
  ADD CONSTRAINT call_records_purpose_check
  CHECK (purpose IS NULL OR purpose IN (
    'inbound_receptionist', 'requested_callback', 'qualified_follow_up',
    'appointment_reminder', 'appointment_confirmation', 'missed_call_callback'
  ));

CREATE INDEX IF NOT EXISTS idx_call_records_lead
  ON call_records (tenant_id, lead_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_call_records_direction
  ON call_records (tenant_id, direction, created_at DESC);

CREATE TABLE IF NOT EXISTS voice_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  call_record_id uuid REFERENCES call_records(id) ON DELETE SET NULL,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  customer_id uuid REFERENCES customers(id) ON DELETE SET NULL,
  provider_call_id text NOT NULL,
  stream_sid text,
  session_status text NOT NULL DEFAULT 'active' CHECK (session_status IN ('active', 'completed', 'failed', 'transferred')),
  known_facts jsonb NOT NULL DEFAULT '{}'::jsonb,
  asked_fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  turn_count integer NOT NULL DEFAULT 0 CHECK (turn_count >= 0),
  last_partial_transcript text,
  usage jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider_call_id)
);

CREATE INDEX IF NOT EXISTS idx_voice_sessions_tenant
  ON voice_sessions (tenant_id, session_status, updated_at DESC);

CREATE TABLE IF NOT EXISTS outbound_call_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL,
  purpose text NOT NULL CHECK (purpose IN (
    'requested_callback', 'qualified_follow_up', 'appointment_reminder',
    'appointment_confirmation', 'missed_call_callback'
  )),
  to_phone text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued', 'scheduled', 'dialing', 'in_progress', 'completed', 'no_answer',
    'busy', 'failed', 'voicemail', 'canceled', 'opted_out'
  )),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 5),
  scheduled_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz,
  next_retry_at timestamptz,
  provider_call_id text,
  consent_evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_outbound_jobs_due
  ON outbound_call_jobs (tenant_id, status, scheduled_at)
  WHERE status IN ('queued', 'scheduled');

CREATE UNIQUE INDEX IF NOT EXISTS uq_outbound_jobs_idempotent
  ON outbound_call_jobs (tenant_id, lead_id, purpose, scheduled_at)
  WHERE lead_id IS NOT NULL AND status IN ('queued', 'scheduled', 'dialing', 'in_progress');

COMMENT ON TABLE voice_sessions IS 'Live telephone receptionist state. Slow Gemini/DB work is recorded here after audio is already in flight.';
COMMENT ON TABLE outbound_call_jobs IS 'Consent-based outbound calls only. Never used for unsolicited marketing.';
