# Windows 11 local setup

Primary path: Node.js API + PostgreSQL. n8n is optional and is not started by these scripts.

## Prerequisites

- Windows 11 Home 64-bit
- Docker Desktop running
- Node.js 20 or newer
- PowerShell

## Exact commands

Open PowerShell in the project folder.

```powershell
Set-ExecutionPolicy -Scope Process Bypass
.\setup.ps1
.\start.ps1
```

In a second PowerShell window:

```powershell
.\test.ps1
```

Stop later with:

```powershell
.\stop.ps1
```

Reset only the local Docker volume (asks for confirmation):

```powershell
.\reset-dev.ps1
```

## URLs after start

- Dashboard (Vite): http://127.0.0.1:5173
- API / health: http://127.0.0.1:3001/health
- Combined production-style dashboard after `npm run build` in `frontend/`: http://127.0.0.1:3001

Demo login: `owner@demo.local` / `ChangeMeNow!23`  
Website ingest key: `rea_demo_local_ingest_key`

## What the scripts do

- `setup.ps1` checks Docker and Node, copies `.env.example` to `.env` if missing, installs npm packages, starts PostgreSQL, migrates, and seeds.
- `start.ps1` loads `.env`, starts PostgreSQL, migrates, seeds, then launches the API on 3001 and Vite on 5173.
- `stop.ps1` stops local Node processes and pauses PostgreSQL. The data volume is kept.
- `test.ps1` runs unit tests, frontend typecheck, and integration tests if the API is up.
- `reset-dev.ps1` wipes the local Docker volume only after you type `RESET`.

## Test the five pipelines

1. Sign in at http://127.0.0.1:5173
2. Open **AI Receptionist** and use the playground, or POST to `/webhooks/website/chat` with `X-Tenant-Api-Key`.
3. Suggested messages:
   - BUY: `I want to buy a 3 bedroom in Dallas, budget 400000 to 450000, preapproved, within 30 days.`
   - SELL: `I want to sell my Dallas house, worth about 520000, ready to list within 30 days.`
   - RENT: `I want to rent a 2 bedroom in Plano, budget 2000, move in next month.`
   - RENT_OUT: `I am a landlord and want to rent out my Dallas house for 2800 a month.`
   - INVEST: `I want to invest 500000 in Dallas for cash flow, buy and hold, 5 year horizon.`
4. Open **CRM** to inspect intent, temperature, score, assigned agent, and call history.
5. Open **Calls** and use the voice simulator (`I want to sell my house in Dallas`).
6. Open **Follow-ups** and click **Run due follow-ups now** (or wait for the worker).
7. Open **Integrations**. Stored keys show as configured. **Verify authentication** runs lightweight provider probes and never prints secrets.

## Website chat widget

```html
<script
  src="http://127.0.0.1:3001/widget/chat-widget.js"
  data-api="http://127.0.0.1:3001"
  data-api-key="rea_demo_local_ingest_key"
  data-title="Demo Dallas Realty"
></script>
```

Unauthorized website requests without a valid `X-Tenant-Api-Key` return 401. There is no `DEFAULT_TENANT_ID` fallback for website ingest.

## Docker-only API

```powershell
docker compose up --build
```

This serves the API and built dashboard on http://127.0.0.1:3001. Vite on 5173 is the live-reload path from `start.ps1`.

## n8n (optional)

Core product does not need n8n. To import the 16 workflows after `.\start.ps1`:

```powershell
# If you run n8n yourself, import in this order:
# 1. workflows\16_ai_conversation_engine.json
# 2. workflows\12_human_takeover.json
# 3. workflows\03_messaging_channel_integration.json
# 4. remaining workflows\01_*.json through 15_*.json
```

Bind the n8n Postgres / Gmail / Twilio credentials after import. Workflow 03 already calls Workflow 16 id `AiConvEngine16Aether01`. Workflow 16 already calls Workflow 12 id `RKuXHPStaxNTvnQw`. Re-copy those ids only if n8n assigns different ids.

Twilio webhook testing without a tunnel (Gather only):

```powershell
curl.exe -X POST http://127.0.0.1:3001/webhooks/voice/twilio -d "From=+12145550100&To=+12145550999&CallSid=CA_local_test"
```

Media Streams still need a public HTTPS URL. See `docs/VOICE.md`.

## Voice on Windows

The voice simulator on **Calls** does not need Twilio. Live inbound Gather TwiML can be posted to `/webhooks/voice/twilio` on `:3001`.

Media Streams need a public HTTPS URL. Set `PUBLIC_BASE_URL` and `VOICE_MEDIA_STREAMS=true`, then point the Twilio number at that host. Add Deepgram and ElevenLabs keys on Integrations for live STT/TTS. Details: `docs/VOICE.md`.

PostgreSQL stays on `127.0.0.1:5432` and must not be published to the internet.
