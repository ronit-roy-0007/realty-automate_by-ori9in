# Provider integration boundary

| Capability | Initial adapter | Stored in database | Credential location |
|---|---|---|---|
| AI extraction | Gemini | model and non-secret settings | n8n credential/secret manager |
| Calendar | Google Calendar | calendar IDs and timezone | n8n OAuth2 credential |
| SMS | Twilio | sender and account mapping | n8n credential |
| WhatsApp | WhatsApp Business Platform | phone number/provider mapping | n8n credential/secret manager |
| Voice | Retell or Vapi | provider account and webhook mapping | n8n credential/secret manager |
| Email | Gmail or SMTP provider | sender/configuration | n8n credential |

Every adapter must normalize into the shared contracts in `schemas/`, write an idempotent receipt, and return provider errors without claiming success. A provider can be replaced by implementing the same normalized event shape.
