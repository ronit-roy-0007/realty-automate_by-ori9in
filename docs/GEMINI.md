# Gemini model configuration

Do not guess model IDs. Paid-only or retired names must not be hardcoded.

## Required env

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Google AI Studio / Gemini API key (`USER_LLM_API_KEY` still accepted) |
| `GEMINI_MODEL` | Primary `generateContent` model ID for this key |
| `GEMINI_FALLBACK_MODEL` | Optional second ID. Used only after 5xx, empty body, or JSON parse failure |
| `GEMINI_TTS_MODEL` | Optional. Unset skips Gemini TTS |
| `GEMINI_STT_MODEL` | Optional. Unset skips Gemini STT |

Unset `GEMINI_MODEL` outside DEMO_MODE raises `GEMINI_MODEL_UNSET`. Auth (401/403/400) and quota (429) are not retried and do not silently switch models.

## Discover IDs for your key

```bash
curl -sS "https://generativelanguage.googleapis.com/v1beta/models?key=YOUR_KEY"
```

Pick a Flash `generateContent` model from that list. Paste the same ID into Integrations or `.env`.

Live discovery was not run in this packaging environment. No Gemini key was read or used here. Code: `backend/src/services/geminiModels.js`.

Dashboard: **Integrations → Discover models for this key** calls `POST /api/integrations/gemini/discover`. Auth and quota failures are not retried.

**Integrations → Verify authentication** lists Models API access as `authentication verified`. That is not `operational` and is not a `generateContent` proof.

## n8n

Workflows 04, 14, and 16 call `$env.GEMINI_MODEL` / `$env.GEMINI_FALLBACK_MODEL` with no hardcoded Flash fallback in the URL.
