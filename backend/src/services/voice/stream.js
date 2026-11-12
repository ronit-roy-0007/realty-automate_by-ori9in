'use strict';

const { WebSocketServer } = require('ws');
const { verifyTwilioSignature, twilioRequestUrl } = require('../messaging');
const { chunkMulaw, mulawToPcm16, upsample8kTo16k } = require('./audio');
const { createFluxSession, transcribeUtterance } = require('./stt');
const {
  getLiveSession,
  createLiveSession,
  persistCallContext,
  greetingFor,
  pushInbound,
  takeUtterance,
  finalizeCall,
  persistLiveState,
  loadLiveCredentials,
  restoreLiveSession,
  interruptGeneration,
  enqueuePendingTurn,
  takePendingTurn,
  prepareStreamTurn,
  persistOutboundTranscript,
  syncStreamTurn,
} = require('./session');
const { streamSpokenTurn } = require('./pipeline');

function sendMark(ws, streamSid, name) {
  if (!ws || ws.readyState !== 1) return;
  ws.send(JSON.stringify({ event: 'mark', streamSid, mark: { name } }));
}

function sendClear(ws, streamSid) {
  if (!ws || ws.readyState !== 1) return;
  ws.send(JSON.stringify({ event: 'clear', streamSid }));
}

function sendMulaw(ws, streamSid, mulaw) {
  if (!ws || ws.readyState !== 1 || !mulaw?.length) return;
  for (const frame of chunkMulaw(mulaw, 160)) {
    ws.send(JSON.stringify({
      event: 'media',
      streamSid,
      media: { payload: frame.toString('base64') },
    }));
  }
}

async function speak(live, text) {
  if (!live?.ws || live.closed || !text) return;
  live.bargeIn = false;
  const generation = live.generation;
  live.speaking = true;
  live.abortController = new AbortController();
  try {
    const mulaw = await synthesizeMulawStreaming(live, text, generation);
    if (live.closed || live.bargeIn || live.generation !== generation) {
      live.speaking = false;
      return;
    }
    sendMark(live.ws, live.streamSid, `turn-${live.usage.turns}`);
    live.speaking = false;
    return mulaw;
  } catch (error) {
    live.speaking = false;
    if (error.name === 'AbortError' || live.bargeIn || live.generation !== generation) return;
    throw error;
  }
}

async function synthesizeMulawStreaming(live, text, generation) {
  const { synthesizeMulaw } = require('./tts');
  const ttsStarted = Date.now();
  const mulaw = await synthesizeMulaw({
    text,
    credentials: live.credentials || {},
    signal: live.abortController?.signal,
    onChunk: (chunk) => {
      if (live.closed || live.bargeIn || live.generation !== generation) return;
      sendMulaw(live.ws, live.streamSid, chunk);
      live.usage.outbound_bytes += chunk.length;
    },
  });
  live.usage.tts_ms += Date.now() - ttsStarted;
  return mulaw;
}

function attachFlux(live) {
  const key = live.credentials?.deepgram_api_key || process.env.DEEPGRAM_API_KEY;
  if (!key || live.flux) return;
  live.partialTranscript = '';
  live.flux = createFluxSession({
    apiKey: key,
    onTranscript: (msg) => {
      if (msg.transcript) live.partialTranscript = msg.transcript;
    },
    onEndOfTurn: (msg) => {
      if (live.closed) return;
      const text = String(msg.transcript || live.partialTranscript || '').trim();
      live.partialTranscript = '';
      if (!text) return;
      if (live.speaking || live.processingTurn) {
        interruptGeneration(live);
        sendClear(live.ws, live.streamSid);
        enqueuePendingTurn(live, text);
        if (!live.processingTurn) drainPendingTurns(live);
        return;
      }
      processSpokenTurn(live, text);
    },
    onError: (error) => console.error('deepgram flux error', error.message),
  });
}

function processSpokenTurn(live, text) {
  if (!live || live.closed || !text) return;
  live.processingTurn = true;
  deliverSpokenTurn(live, text)
    .catch((error) => console.error('flux turn failed', error.message))
    .finally(() => {
      live.processingTurn = false;
      drainPendingTurns(live);
    });
}

function drainPendingTurns(live) {
  if (!live || live.closed || live.processingTurn) return;
  const next = takePendingTurn(live);
  if (next) processSpokenTurn(live, next);
}

async function deliverSpokenTurn(live, text) {
  const startedGeneration = live.generation;
  const prepared = await prepareStreamTurn(live, text);
  if (live.closed) return;
  if (live.generation !== startedGeneration || live.bargeIn) return;
  if (prepared.transferTo || prepared.hangup || !prepared.prompt) {
    await deliverTurn(live, prepared);
    if (prepared.reply) await persistOutboundTranscript(live, prepared.reply, prepared.facts).catch(() => {});
    return;
  }
  live.bargeIn = false;
  const generation = live.generation;
  live.speaking = true;
  const streamed = await streamSpokenTurn({
    live,
    prompt: prepared.prompt,
    model: live.credentials?.model,
    apiKey: live.credentials?.api_key,
    onAudio: (chunk) => {
      sendMulaw(live.ws, live.streamSid, chunk);
      live.usage.outbound_bytes += chunk.length;
    },
  });
  if (live.closed) return;
  if (streamed.interrupted || live.bargeIn || live.generation !== generation) {
    live.speaking = false;
    return;
  }
  sendMark(live.ws, live.streamSid, `turn-${live.usage.turns}`);
  live.speaking = false;
  await syncStreamTurn(live, {
    transcript: prepared.transcript,
    spoken: streamed.spoken,
    interrupted: streamed.interrupted,
  }).catch(() => {});
  persistLiveState(live).catch(() => {});
}

function sendTwimlRedirect(live, twiml) {
  if (!live?.ws || live.ws.readyState !== 1) return false;
  live.ws.send(JSON.stringify({
    event: 'twiml',
    streamSid: live.streamSid,
    twiml,
  }));
  return true;
}

async function deliverTurn(live, turn) {
  if (!turn?.reply) return;
  if (turn.transferTo) {
    live.pendingTransfer = turn.transferTo;
    await speak(live, turn.reply);
    const base = String(process.env.PUBLIC_BASE_URL || process.env.WEBHOOK_PUBLIC_URL || '').replace(/\/$/, '');
    const action = base
      ? `${base}/webhooks/voice/twilio/transfer?tenant=${encodeURIComponent(live.tenantId)}&callSid=${encodeURIComponent(live.callSid || '')}`
      : '';
    const { twimlDial } = require('../messaging');
    const redirected = sendTwimlRedirect(live, twimlDial({ number: turn.transferTo, action, timeout: 20 }));
    if (!redirected) {
      await finalizeCall(live, { status: 'completed', outcome: 'transfer_failed' });
      if (live.ws) live.ws.close();
      return;
    }
    persistLiveState(live).catch(() => {});
    return;
  }
  if (turn.hangup) {
    await speak(live, turn.reply);
    await finalizeCall(live, { status: 'completed', outcome: 'callback_scheduled' });
    if (live.ws) live.ws.close();
    return;
  }
  await speak(live, turn.reply);
  persistLiveState(live).catch(() => {});
}

function requireWebhookSignatures() {
  return String(process.env.REQUIRE_WEBHOOK_SIGNATURES || '').toLowerCase() === 'true';
}

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

async function streamUpgradeAllowed(req) {
  if (!requireWebhookSignatures() || demoModeEnabled()) return true;
  const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
  const fakeReq = {
    headers: req.headers,
    protocol: proto,
    originalUrl: req.url,
    get(name) { return req.headers[String(name).toLowerCase()]; },
  };
  let token = process.env.TWILIO_AUTH_TOKEN;
  try {
    const urlObj = new URL(req.url, 'http://localhost');
    const tenantId = urlObj.searchParams.get('tenant');
    if (tenantId) {
      const { withTenant } = require('../../db');
      const { loadVault } = require('../credentials');
      await withTenant(tenantId, async (c) => {
        const vault = await loadVault(c, tenantId, 'twilio');
        if (vault?.auth_token) token = vault.auth_token;
      }).catch(() => {});
    }
  } catch { /* keep default token */ }
  return verifyTwilioSignature({
    authToken: token,
    url: twilioRequestUrl(fakeReq),
    params: {},
    signature: req.headers['x-twilio-signature'],
  });
}

function attachVoiceStream(server) {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', async (req, socket, head) => {
    const url = req.url || '';
    if (!url.startsWith('/webhooks/voice/stream')) {
      return;
    }
    const allowed = await streamUpgradeAllowed(req).catch(() => false);
    if (!allowed) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    let live = null;
    let callSid = null;

    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const event = msg.event;
      if (event === 'connected') return;
      if (event === 'start') {
        const start = msg.start || {};
        const params = start.customParameters || start.custom_parameters || {};
        callSid = start.callSid || params.callSid || params.call_sid;
        const tenantId = params.tenantId || params.tenant_id;
        if (!callSid || !tenantId) {
          ws.close();
          return;
        }
        live = getLiveSession(callSid) || await restoreLiveSession(callSid, tenantId).catch(() => null);
        if (!live) {
          try {
            const ctx = await persistCallContext({
              tenantId,
              from: params.from || start.from || '',
              to: params.to || start.to || '',
              callSid,
              direction: params.direction || 'inbound',
              purpose: params.purpose || 'inbound_receptionist',
            });
            live = createLiveSession({
              tenantId,
              callSid,
              from: params.from,
              to: params.to,
              direction: params.direction || 'inbound',
              purpose: params.purpose || 'inbound_receptionist',
              customerId: ctx.customer.id,
              leadId: ctx.lead.id,
              conversationId: ctx.conversation.id,
              callRecordId: ctx.callRecord.id,
            });
          } catch (error) {
            console.error('voice stream start failed', error.message);
            ws.close();
            return;
          }
        }
        live.ws = ws;
        live.streamSid = start.streamSid || msg.streamSid;
        await loadLiveCredentials(live).catch(() => {});
        attachFlux(live);
        persistLiveState(live).catch(() => {});
        const greet = params.skipGreeting === 'true'
          ? null
          : (params.greeting || await greetingFor(tenantId, callSid));
        if (greet) {
          speak(live, greet).catch((error) => console.error('voice greeting failed', error.message));
        }
        return;
      }
      if (!live) return;
      if (event === 'media' && msg.media?.payload) {
        const result = pushInbound(live, msg.media.payload);
        if (result.bargeIn) {
          sendClear(ws, live.streamSid);
          live.speaking = false;
        }
        if (live.flux) {
          try {
            const pcm8 = mulawToPcm16(Buffer.from(msg.media.payload, 'base64'));
            live.flux.sendPcm16(upsample8kTo16k(pcm8));
          } catch { /* keep local VAD path */ }
        }
        if (!live.flux && result.endOfTurn) {
          const mulaw = takeUtterance(live);
          if (live.processingTurn) {
            live.pendingAudio = live.pendingAudio || [];
            live.pendingAudio.push(mulaw);
            return;
          }
          live.processingTurn = true;
          transcribeUtterance({ pcm16: mulawToPcm16(mulaw), credentials: live.credentials || {} })
            .then((stt) => deliverSpokenTurn(live, stt.text || ''))
            .catch((error) => console.error('voice turn failed', error.message))
            .finally(() => {
              live.processingTurn = false;
              if (live.pendingAudio?.length) {
                const queued = live.pendingAudio.shift();
                if (queued?.length && !live.closed) {
                  live.processingTurn = true;
                  transcribeUtterance({ pcm16: mulawToPcm16(queued), credentials: live.credentials || {} })
                    .then((stt) => deliverSpokenTurn(live, stt.text || ''))
                    .catch((error) => console.error('voice queued turn failed', error.message))
                    .finally(() => {
                      live.processingTurn = false;
                      drainPendingTurns(live);
                    });
                  return;
                }
              }
              drainPendingTurns(live);
            });
        }
        return;
      }
      if (event === 'stop' || event === 'closed') {
        await finalizeCall(live, { status: 'completed', outcome: 'hangup' }).catch(() => {});
      }
    });

    ws.on('close', () => {
      if (live && !live.closed) {
        finalizeCall(live, { status: 'completed', outcome: 'hangup' }).catch(() => {});
      }
    });
    ws.on('error', (error) => {
      console.error('voice stream socket error', error?.message || error);
    });
  });

  return wss;
}

module.exports = { attachVoiceStream, sendMulaw, speak, interruptGeneration, streamUpgradeAllowed };
