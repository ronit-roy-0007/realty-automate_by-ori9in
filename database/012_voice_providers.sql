-- Migration 012: allow Deepgram and ElevenLabs on tenant_integrations.
-- Idempotent upgrade for databases that already applied 011 before this check existed.
-- Safe to re-run. Does not delete customer data.

ALTER TABLE tenant_integrations DROP CONSTRAINT IF EXISTS tenant_integrations_provider_check;
ALTER TABLE tenant_integrations
  ADD CONSTRAINT tenant_integrations_provider_check
  CHECK (provider IN (
    'gemini', 'google_calendar', 'twilio', 'whatsapp', 'retell', 'vapi',
    'gmail', 'smtp', 'deepgram', 'elevenlabs', 'other'
  ));
