# Webhook reference

Public webhook contracts are defined in `schemas/website_webhook.json`, `schemas/voice_webhook.json` and `schemas/messaging_webhook.json`.

## General rules

- Use HTTPS POST.
- Send a provider signature and timestamp where supported.
- Resolve tenant from the validated key/signature/provider account; do not trust a body tenant ID.
- Reject stale signatures, malformed JSON, unsupported content types and oversized bodies.
- Return a short correlation ID and do not expose stack traces or provider secrets.
- Persist the external event ID before side effects. A replay returns the original idempotent result.

## Website form

`POST /webhook/website-lead` with `X-Tenant-Api-Key` or a signed server-to-server request. Required fields are `full_name`, at least one contact method, and `intent`. See the schema for allowed intent values.

## Twilio voice

`POST /webhooks/voice/twilio` returns Gather TwiML or a Media Stream instruction. Follow-up speech: `POST /webhooks/voice/twilio/gather`. Transfer result: `POST /webhooks/voice/twilio/transfer`. Call status: `POST /webhooks/voice/twilio/status`. Bidirectional audio: `GET/upgrade /webhooks/voice/stream`.

Dashboard simulator: `POST /api/voice/simulate` (authenticated). Not a PSTN call.

## Future chatbot

The website chatbot should call the same backend identity and conversation endpoint rather than writing directly to PostgreSQL. It must send a server-generated conversation token and preserve the channel as `website`.
