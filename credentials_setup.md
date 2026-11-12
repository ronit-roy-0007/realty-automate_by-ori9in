# Credential setup

Demo/local runs do not require real provider credentials (`DEMO_MODE=true`). Production does. Prefer the dashboard Integrations page; values are encrypted in `credential_vault`. n8n credentials remain valid if you use the optional n8n companion.

## n8n encryption

Set a persistent, high-entropy `N8N_ENCRYPTION_KEY` before saving any n8n credential. Losing it makes stored credentials unrecoverable. Do not place the key in Git.

## PostgreSQL

Configure an n8n PostgreSQL credential using the database host, port, database, user and password from the deployment environment. Prefer TLS for hosted databases. The workflow database user must not be exposed to the browser.

## Gemini

Create a Google AI Studio/Gemini API key and store it in an n8n credential or secret manager when Phase 2 is enabled. Do not paste it into workflow Code nodes or JSON exports.

The qualification workflow retries the primary `GEMINI_MODEL` and then uses `GEMINI_FALLBACK_MODEL` for temporary 5xx/empty/parse failures. Set both from the Gemini Models API for your key. Do not guess IDs. Restart n8n after changing these environment variables.

## Google Calendar

Create a Google Cloud OAuth client, enable Google Calendar API, configure the n8n Google Calendar OAuth2 credential, and authorize the tenant-owned calendar. Use a separate calendar per agency or agent as appropriate. Calendar availability must be checked immediately before event creation.

## Twilio and WhatsApp

Use n8n credentials for Twilio Account SID/Auth Token and WhatsApp Business Platform access tokens. Configure provider callback URLs, signing secrets and opt-in/template policies. Never use a WhatsApp access token in a public frontend.

## Retell/Vapi

Create the selected voice provider credential and register the webhook signing secret if the provider supports one. The normalization layer will accept provider-specific payloads without coupling the database to one vendor.
