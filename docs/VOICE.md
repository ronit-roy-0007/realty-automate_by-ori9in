# Voice receptionist

Twilio is the telephone path. Gemini Flash (verified via Models API) is the intelligence layer. Deepgram Flux is streaming STT. ElevenLabs Flash v2.5 is streaming TTS. Retell and Vapi are transcript ingest only.

## Modes

| Mode | When | Path |
| --- | --- | --- |
| Gather (default locally) | No public HTTPS URL | Twilio posts speech to `/webhooks/voice/twilio/gather` |
| Media Streams | `PUBLIC_BASE_URL` is `https://...` or `VOICE_MEDIA_STREAMS=true` | Twilio streams mulaw to `/webhooks/voice/stream` |

Gather works on Windows without a tunnel. Media Streams need Twilio to reach a public `wss://` URL.

## Pipeline (Media Streams)

1. Twilio Voice webhook returns Stream TwiML.
2. Twilio Media Streams send 8 kHz mulaw frames to `/webhooks/voice/stream`.
3. Audio is decoded to PCM16 and Hermite-resampled to 16 kHz.
4. Deepgram Flux (`wss://api.deepgram.com/v2/listen?model=flux-general-en`) transcribes with EndOfTurn.
5. Gemini generates the spoken reply (`GEMINI_MODEL` from env/vault; no guessed IDs).
6. ElevenLabs Flash v2.5 streams `ulaw_8000` back to Twilio.
7. Caller barge-in aborts the in-flight generation and clears Twilio playback.

Fallbacks: Deepgram nova-2 REST, then Gemini STT if `GEMINI_STT_MODEL` is set. Gemini TTS only if `GEMINI_TTS_MODEL` is set. DEMO_MODE uses a local mulaw tone.

No listing, CRM fact, or appointment is invented. Inventory comes from live `properties` rows.

## Windows local (Gather)

1. Start PostgreSQL + API with `.\start.ps1`
2. Sign in at http://127.0.0.1:5173
3. Open **Calls** and use the voice simulator (`POST /api/voice/simulate`)
4. Optional: POST form-urlencoded to `http://127.0.0.1:3001/webhooks/voice/twilio` with `From`, `To`, `CallSid` (local DEMO_MODE skips Twilio signatures)

The simulator uses the same conversation engine as the phone path. It does not place a PSTN call.

## Windows local with a tunnel (Media Streams)

Twilio cannot reach `127.0.0.1`. Use a tunnel you already trust (Cloudflare Tunnel, ngrok, or similar) and set:

```
PUBLIC_BASE_URL=https://your-public-host.example
VOICE_MEDIA_STREAMS=true
REQUIRE_WEBHOOK_SIGNATURES=false
DEEPGRAM_API_KEY=
ELEVENLABS_API_KEY=
GEMINI_API_KEY=
GEMINI_MODEL=
```

Then in Twilio:

- Voice webhook: `https://your-public-host.example/webhooks/voice/twilio`
- Status callback: `https://your-public-host.example/webhooks/voice/twilio/status`

Do not expose PostgreSQL. Do not set `CORS_ORIGIN=*`.

## Production

- `REQUIRE_WEBHOOK_SIGNATURES=true`
- `TWILIO_AUTH_TOKEN` set
- Unsigned Twilio posts to `/webhooks/voice/twilio`, `/gather`, `/transfer`, `/status`, and Media Streams upgrades return 401
- Nginx already upgrades `/webhooks/voice/stream`
- Outbound calls are consent-based only (see TCPA below)
- Persist voice sessions in PostgreSQL (`live_state`, `generation`) so a second API instance can recover
- After a voice turn, follow-up sequences are stored as SMS (voice is not a follow-up send channel)

## Intents and CRM

Every inbound call creates or reuses a customer, open lead, conversation, and `call_records` row. Five intents: BUY, SELL, RENT, RENT_OUT, INVEST (+ UNKNOWN). Temperature is HOT / MEDIUM / COLD / PENDING from deterministic backend scoring.

Caller can request a human (`agent`, `representative`, …). The API dials an active agent with a phone number, or promises a callback.

Inbound calls write `inbound_inquiry` / `inbound_call_at` only. That is not marketing consent and does not set `voice: true`.

## Outbound TCPA

Allowed purposes only:

- `requested_callback`
- `qualified_follow_up`
- `appointment_reminder`
- `appointment_confirmation`
- `missed_call_callback`

Calling window: 08:00-21:00 in the called party's timezone. DNC / opted-out customers are never dialed. Retry limit default 3. Dashboard **Queue outbound** records consent evidence for that request; it is not a marketing blast.

Recording disclosure is prepended to the greeting unless `configuration.recording_disclosure` is false.

## STT / TTS

- STT primary: Deepgram Flux streaming (`DEEPGRAM_API_KEY` or vault `deepgram`)
- STT fallback: Deepgram nova-2 REST, then Gemini STT if `GEMINI_STT_MODEL` is set
- TTS primary: ElevenLabs Flash v2.5 stream (`ELEVENLABS_API_KEY`, default voice `EXAVITQu4vr4xnSDxMaL`)
- TTS fallback: Gemini TTS only if `GEMINI_TTS_MODEL` is set
- DEMO_MODE: STT is local/empty unless `_demoText`; TTS is a mulaw tone

Latency targets (not guarantees): 0.7-1.5s for a normal turn, 1.5-3s for inventory or booking. This packaging environment did not measure live STT/LLM/TTS because provider keys were unset.

Live PSTN, Deepgram Flux, ElevenLabs stream, and Gemini generateContent are not verified in this packaging environment.
