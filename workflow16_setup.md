# Workflow 16 – AI Conversation Engine Setup Guide (RC1)

## Scope
Workflow 16 (`AiConvEngine16Aether01`) provides an end-to-end, multi-turn AI conversation engine for WhatsApp and SMS leads. It is fully integrated with Workflow 03 (Messaging Channel Ingestion), Workflow 12 (Human Takeover), and Workflow 04 (Lead Qualification).

### Key Features
1. **Multi-Provider Ingestion**: Ingests inbound messages from Twilio (SMS/WhatsApp) and native Meta WhatsApp Cloud API (single/multi-entry, text, and button replies).
2. **Contextual Multi-Turn Conversation**: Loads tenant-isolated conversation history (up to 20 recent messages), agency profile, business hours, and current lead profile.
3. **Primary & Fallback Gemini Support**: Executes generative conversation turn against `GEMINI_MODEL`, falling back automatically to `GEMINI_FALLBACK_MODEL` upon HTTP 429, 503, or invalid responses.
4. **Deterministic Fact Extraction & Protection**: Extracts customer facts (budget, location, property type, beds/baths, timeline). Sanitizes facts to prevent model-inferred scores (`BLOCKED_KEYS`) or invalid budget ranges from reaching the database. Uses `COALESCE` so existing lead facts are never overwritten with empty values.
5. **Automated Qualification Handoff**: Triggers Workflow 04 (`Gxv2PBvx7NIAmh8G`) once 3 or more valid core facts are accumulated and the lead is not in human takeover.
6. **Human Escalation & Takeover**: Detects explicit requests for human agents, transitions conversation state to `human_requested`, and calls Workflow 12 (`RKuXHPStaxNTvnQw`) to alert assigned agents while halting automated replies.
7. **Accurate Provider Status Tracking**: Outbound sends through Twilio or Meta Cloud API are tracked; failed provider requests are persisted as `failed` and never marked `delivered`.

---

## Required n8n Environment Configuration

Set the following environment variables in your n8n environment:

### Database & Core
- **`DEFAULT_TENANT_ID`**: Default UUID used when resolving single-tenant or demo traffic (e.g. `00000000-0000-4000-8000-000000000001`).
- **Postgres Credential**: Configure an n8n PostgreSQL credential named `Postgres account` connecting to the Aether Realty database.

### Gemini AI
- **`GEMINI_API_KEY`**: Google Gemini API key.
- **`GEMINI_MODEL`**: Primary generation model (e.g., `gemini-2.0-flash`).
- **`GEMINI_FALLBACK_MODEL`**: Fallback generation model (e.g., `gemini-1.5-flash`).

### Twilio (when using Twilio provider)
- **`TWILIO_ACCOUNT_SID`**: Twilio Account SID.
- **`TWILIO_AUTH_TOKEN`**: Twilio Auth Token.
- **`TWILIO_SMS_FROM`**: Outbound SMS sender number.
- **`TWILIO_WHATSAPP_FROM`**: Outbound WhatsApp sender number (without `whatsapp:` prefix).
- **Twilio Credential**: Configure an n8n HTTP Basic Auth credential named `Twilio WhatsApp Basic Auth` (Username: Account SID, Password: Auth Token).

### Meta WhatsApp Cloud API (when using Meta provider)
- **`META_GRAPH_API_VERSION`**: Meta Graph version (default: `v23.0`).
- **`META_PHONE_NUMBER_ID`**: WhatsApp Business Phone Number ID.
- **`META_WHATSAPP_ACCESS_TOKEN`**: System User or Permanent Access Token with `whatsapp_business_messaging` permission.
- **`META_APP_SECRET`**: App Secret for webhook HMAC-SHA256 signature verification.

---

## Workflow Import Order

1. **Import `12_human_takeover.json`**:
   - Verify ID: `RKuXHPStaxNTvnQw`.
   - Assign `Postgres account` to database nodes.
   - Assign Gmail credential to `Notify assigned agent` if agent email dispatch is enabled.
2. **Import `04_ai_lead_qualification.json`**:
   - Verify ID: `Gxv2PBvx7NIAmh8G`.
   - Assign `Postgres account` to database nodes.
3. **Import `16_ai_conversation_engine.json`**:
   - Verify ID: `AiConvEngine16Aether01`.
   - Assign `Postgres account` to `Load conversation context`, `Persist customer facts`, `Set human takeover`, and `Save outbound message`.
   - Assign `Twilio WhatsApp Basic Auth` to `Send via Twilio`.
   - Confirm executeWorkflow node `Notify human takeover` targets `RKuXHPStaxNTvnQw`.
   - Confirm executeWorkflow node `Qualify via Workflow 04` targets `Gxv2PBvx7NIAmh8G`.
4. **Import `03_messaging_channel_integration.json`**:
   - Verify ID: `STWXoBv2ythnV487`.
   - Assign `Postgres account` to `Resolve provider tenant` and `Persist inbound message`.
   - Confirm executeWorkflow node `AI Conversation Engine` targets `AiConvEngine16Aether01`.

---

## Node Verification & Connection Map

```mermaid
flowchart TD
    W03[WF03: Messaging Channel] -->|inbound_message & not duplicate & not takeover| W16_Trigger[When called by Workflow 03]
    W16_Trigger --> W16_Check[Check duplicate and takeover]
    W16_Check -->|true| W16_LoadCtx[Load conversation context]
    W16_LoadCtx --> W16_Prompt[Prepare conversation prompt]
    W16_Prompt --> W16_Gemini[Gemini conversation response]
    W16_Gemini -->|success| W16_Parse[Parse AI response]
    W16_Gemini -->|error| W16_HasFallback{Has Gemini fallback?}
    W16_HasFallback -->|yes| W16_Fallback[Gemini fallback conversation]
    W16_HasFallback -->|no| W16_Parse
    W16_Fallback --> W16_Parse
    W16_Parse --> W16_Sanitize[Sanitize extracted facts]
    W16_Sanitize --> W16_PersistFacts[Persist customer facts]
    W16_PersistFacts --> W16_RestoreFacts[Restore after facts]
    W16_RestoreFacts --> W16_EscCheck{Escalation requested?}
    W16_EscCheck -->|yes| W16_Takeover[Set human takeover]
    W16_Takeover --> W16_RestorePayload[Restore conversation payload]
    W16_RestorePayload --> W16_NotifyHuman[Notify human takeover WF12]
    W16_NotifyHuman --> W16_ProviderCheck{Is Twilio provider?}
    W16_EscCheck -->|no| W16_QualCheck{Should qualify?}
    W16_QualCheck -->|yes >= 3 facts| W16_Qualify[Qualify via Workflow 04]
    W16_Qualify --> W16_RestoreQual[Restore after qualification]
    W16_RestoreQual --> W16_ProviderCheck
    W16_QualCheck -->|no| W16_ProviderCheck
    W16_ProviderCheck -->|Twilio| W16_SendTwilio[Send via Twilio]
    W16_ProviderCheck -->|Meta| W16_SendMeta[Send via Meta Cloud API]
    W16_SendTwilio --> W16_PrepOut[Prepare outbound record]
    W16_SendMeta --> W16_PrepOut
    W16_PrepOut --> W16_SaveOut[Save outbound message]
```

---

## Operational Notes
- **Tenant Isolation**: Every SQL node sets `set_config('app.tenant_id', $1, true)` and explicitly scopes queries by `tenant_id`.
- **Deduplication**: Inbound webhooks are indexed on `(tenant_id, provider, external_event_id)` and tagged as duplicate on conflict.
- **Quiet Hours & TCPA**: Outbound automated follow-ups observe tenant quiet hours (20:00 - 08:00) and verify customer opt-in state.
