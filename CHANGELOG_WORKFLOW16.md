# Patch changelog – Workflow 16

## Added
- `workflows/16_ai_conversation_engine.json`: reusable conversational sub-workflow with context retrieval, Gemini structured response, Twilio/Meta outbound branches, human escalation state update, and outbound message persistence.
- `workflow16_setup.md`: import/configuration and limitations.

## Modified
- `workflows/03_messaging_channel_integration.json`: improved WhatsApp channel detection (including `whatsapp:` addresses), improved normalized event metadata, customer upsert for first-time contacts, active lead association/creation, conversation upsert, inbound message persistence, opt-out short-circuit, and call to Workflow 16 instead of Workflow 04 for ordinary inbound messages.

## Intentionally unchanged
- Workflows 01, 02, 04–15; database migrations; existing credential records. Workflow 04 remains qualification-only.

## Known integration tasks
- Bind Postgres, Twilio HTTP Basic Auth, and Gmail credentials in n8n after import (`REPLACE_WITH_*` IDs).
- Set `GEMINI_API_KEY`, `GEMINI_MODEL`, and optional `GEMINI_FALLBACK_MODEL` from the Models API for that key, then restart n8n.
- Workflow 03 persist now routes to `Should run AI` (id `AiConvEngine16Aether01`). Re-copy that id only if n8n assigns a different id on import.
- Workflow 16 uses `$env.GEMINI_FALLBACK_MODEL` only when set, then notifies Workflow 12 (`RKuXHPStaxNTvnQw`) before restoring the conversation payload for Twilio/Meta send.
- Live Meta/Twilio/Gemini/Gmail delivery is not verified in this packaging environment.
