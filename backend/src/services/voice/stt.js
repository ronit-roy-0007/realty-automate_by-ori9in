'use strict';

const { WebSocket } = require('ws');
const { encodeWavPcm16, upsample8kTo16k } = require('./audio');

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

function transcribeLocal(pcm16) {
  const text = pcm16 && pcm16._demoText ? String(pcm16._demoText) : '';
  return { text, confidence: text ? 0.9 : 0, provider: 'local' };
}

function fluxUrl() {
  const model = process.env.DEEPGRAM_FLUX_MODEL || 'flux-general-en';
  const params = new URLSearchParams({
    model,
    encoding: 'linear16',
    sample_rate: '16000',
    eot_threshold: String(process.env.DEEPGRAM_EOT_THRESHOLD || '0.7'),
  });
  if (process.env.DEEPGRAM_EAGER_EOT) params.set('eager_eot_threshold', String(process.env.DEEPGRAM_EAGER_EOT));
  return `wss://api.deepgram.com/v2/listen?${params.toString()}`;
}

function parseFluxMessage(raw) {
  let msg;
  try { msg = JSON.parse(raw.toString()); } catch { return null; }
  const type = msg.type || msg.event || '';
  const event = msg.event || msg.Event || type;
  const transcript = String(msg.transcript || msg.text || '').trim();
  const confidence = Number(msg.end_of_turn_confidence || msg.confidence || 0);
  return { type, event, transcript, confidence, raw: msg };
}

function createFluxSession({ apiKey, onTranscript, onEndOfTurn, onError }) {
  if (!apiKey) return null;
  const ws = new WebSocket(fluxUrl(), {
    headers: { Authorization: `Token ${apiKey}` },
  });
  let closed = false;
  const pending = [];

  ws.on('open', () => {
    for (const chunk of pending) {
      if (ws.readyState === 1) ws.send(chunk);
    }
    pending.length = 0;
  });
  ws.on('message', (raw) => {
    const parsed = parseFluxMessage(raw);
    if (!parsed) return;
    if (parsed.transcript && onTranscript) onTranscript(parsed);
    const event = String(parsed.event || parsed.type || '');
    if (/EndOfTurn/i.test(event) && onEndOfTurn) onEndOfTurn(parsed);
  });
  ws.on('error', (error) => {
    if (onError) onError(error);
  });
  ws.on('close', () => { closed = true; });

  return {
    sendPcm16(pcm16k) {
      if (!pcm16k || !pcm16k.length || closed) return;
      if (ws.readyState === 1) ws.send(pcm16k);
      else pending.push(pcm16k);
    },
    close() {
      closed = true;
      try {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ type: 'CloseStream' }));
          ws.close();
        } else ws.terminate();
      } catch { /* ignore */ }
    },
    get readyState() { return ws.readyState; },
  };
}

async function transcribeDeepgram({ apiKey, pcm16, sampleRate = 8000, language = 'en-US' }) {
  if (!apiKey) return null;
  const wav = encodeWavPcm16(pcm16, sampleRate);
  const url = `https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true&language=${encodeURIComponent(language.split('-')[0] || 'en')}&sample_rate=${sampleRate}&encoding=linear16`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Token ${apiKey}`,
      'Content-Type': 'audio/wav',
    },
    body: wav,
  });
  if (!response.ok) return null;
  const json = await response.json();
  const alt = json.results?.channels?.[0]?.alternatives?.[0];
  return {
    text: String(alt?.transcript || '').trim(),
    confidence: Number(alt?.confidence || 0),
    provider: 'deepgram',
  };
}

async function transcribeGemini({ apiKey, pcm16, sampleRate = 8000 }) {
  if (!apiKey) return null;
  const wav = encodeWavPcm16(pcm16, sampleRate);
  const model = process.env.GEMINI_STT_MODEL;
  if (!model) return null;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{
        parts: [
          { text: 'Transcribe this English telephone audio. Return JSON {"text":"...","confidence":0-1}. If silence or unintelligible, text must be empty.' },
          { inline_data: { mime_type: 'audio/wav', data: wav.toString('base64') } },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0 },
    }),
  });
  if (!response.ok) return null;
  const body = await response.json();
  const raw = body.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(String(raw).replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim());
    return { text: String(parsed.text || '').trim(), confidence: Number(parsed.confidence || 0.6), provider: 'gemini' };
  } catch {
    return { text: String(raw).trim(), confidence: 0.5, provider: 'gemini' };
  }
}

async function transcribeUtterance({ pcm16, credentials = {}, language = 'en-US' }) {
  if (demoModeEnabled()) return transcribeLocal(pcm16);
  if (!pcm16 || !pcm16.length) return { text: '', confidence: 0, provider: 'empty' };
  const deepgram = await transcribeDeepgram({
    apiKey: credentials.deepgram_api_key || process.env.DEEPGRAM_API_KEY,
    pcm16,
    language,
  }).catch(() => null);
  if (deepgram && deepgram.text) return deepgram;
  const gemini = await transcribeGemini({
    apiKey: credentials.gemini_api_key || credentials.api_key || process.env.GEMINI_API_KEY || process.env.USER_LLM_API_KEY,
    pcm16,
  }).catch(() => null);
  if (gemini) return gemini;
  return { text: '', confidence: 0, provider: 'unavailable' };
}

module.exports = {
  transcribeUtterance,
  transcribeLocal,
  createFluxSession,
  parseFluxMessage,
  upsample8kTo16k,
};
