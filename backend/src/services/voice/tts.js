'use strict';

const { pcm16ToMulaw, downsampleTo8k } = require('./audio');

const DEFAULT_VOICE_ID = 'EXAVITQu4vr4xnSDxMaL';
const DEFAULT_MODEL = 'eleven_flash_v2_5';

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

function tonePcm16(text, sampleRate = 8000) {
  const seconds = Math.min(8, Math.max(0.4, String(text || '').length / 14));
  const samples = Math.floor(sampleRate * seconds);
  const out = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const t = i / sampleRate;
    const env = Math.min(1, i / 400) * Math.min(1, (samples - i) / 400);
    const sample = Math.round(Math.sin(2 * Math.PI * 210 * t) * 4000 * env);
    out.writeInt16LE(sample, i * 2);
  }
  return out;
}

function voiceSettings(credentials = {}) {
  return {
    stability: Number(credentials.voice_stability || process.env.ELEVENLABS_STABILITY || 0.45),
    similarity_boost: Number(credentials.voice_similarity || process.env.ELEVENLABS_SIMILARITY || 0.75),
    style: Number(credentials.voice_style || process.env.ELEVENLABS_STYLE || 0.15),
    use_speaker_boost: String(process.env.ELEVENLABS_SPEAKER_BOOST || 'true') !== 'false',
    speed: Number(credentials.voice_speed || process.env.ELEVENLABS_SPEED || 1),
  };
}

function elevenLabsVoiceId(credentials = {}) {
  return credentials.elevenlabs_voice_id
    || process.env.ELEVENLABS_VOICE_ID
    || DEFAULT_VOICE_ID;
}

function elevenLabsModel(credentials = {}) {
  return credentials.elevenlabs_model
    || process.env.ELEVENLABS_MODEL
    || DEFAULT_MODEL;
}

async function synthesizeElevenLabsMulaw({ apiKey, text, credentials = {}, signal }) {
  if (!apiKey || !text) return null;
  const voiceId = elevenLabsVoiceId(credentials);
  const modelId = elevenLabsModel(credentials);
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=ulaw_8000&optimize_streaming_latency=3`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/octet-stream',
    },
    body: JSON.stringify({
      text,
      model_id: modelId,
      voice_settings: voiceSettings(credentials),
    }),
    signal,
  });
  if (!response.ok) return null;
  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

async function streamElevenLabsMulaw({ apiKey, text, credentials = {}, signal, onChunk }) {
  if (!apiKey || !text) return Buffer.alloc(0);
  const voiceId = elevenLabsVoiceId(credentials);
  const modelId = elevenLabsModel(credentials);
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream?output_format=ulaw_8000&optimize_streaming_latency=3`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/octet-stream',
    },
    body: JSON.stringify({
      text,
      model_id: modelId,
      voice_settings: voiceSettings(credentials),
    }),
    signal,
  });
  if (!response.ok || !response.body) {
    const fallback = await synthesizeElevenLabsMulaw({ apiKey, text, credentials, signal }).catch(() => null);
    if (fallback && onChunk) onChunk(fallback);
    return fallback || Buffer.alloc(0);
  }
  const reader = response.body.getReader();
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value?.length) continue;
    const buf = Buffer.from(value);
    chunks.push(buf);
    if (onChunk) onChunk(buf);
  }
  return chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0);
}

async function synthesizeGeminiPcm({ apiKey, text, voiceName = 'Kore' }) {
  if (!apiKey || !text) return null;
  const model = process.env.GEMINI_TTS_MODEL;
  if (!model) return null;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `Speak this naturally as a US real-estate receptionist, no stage directions: ${text}` }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
      },
    }),
  });
  if (!response.ok) return null;
  const json = await response.json();
  const b64 = json.candidates?.[0]?.content?.parts?.find((part) => part.inlineData || part.inline_data)?.inlineData?.data
    || json.candidates?.[0]?.content?.parts?.find((part) => part.inlineData || part.inline_data)?.inline_data?.data;
  if (!b64) return null;
  return Buffer.from(b64, 'base64');
}

async function synthesizeMulaw({ text, credentials = {}, signal, onChunk }) {
  const spoken = String(text || '').trim();
  if (!spoken) return Buffer.alloc(0);
  if (demoModeEnabled()) {
    const mulaw = pcm16ToMulaw(tonePcm16(spoken));
    if (onChunk) onChunk(mulaw);
    return mulaw;
  }
  const elevenKey = credentials.elevenlabs_api_key || process.env.ELEVENLABS_API_KEY;
  if (elevenKey) {
    const streamed = await streamElevenLabsMulaw({
      apiKey: elevenKey,
      text: spoken,
      credentials,
      signal,
      onChunk,
    }).catch(() => null);
    if (streamed && streamed.length) return streamed;
  }
  const geminiKey = credentials.gemini_api_key || credentials.api_key || process.env.GEMINI_API_KEY || process.env.USER_LLM_API_KEY;
  const pcm = await synthesizeGeminiPcm({
    apiKey: geminiKey,
    text: spoken,
    voiceName: credentials.voice_name || process.env.GEMINI_TTS_VOICE || 'Kore',
  }).catch(() => null);
  if (pcm && pcm.length) {
    const pcm8 = downsampleTo8k(pcm, 24000);
    const mulaw = pcm16ToMulaw(pcm8);
    if (onChunk) onChunk(mulaw);
    return mulaw;
  }
  const fallback = pcm16ToMulaw(tonePcm16(spoken));
  if (onChunk) onChunk(fallback);
  return fallback;
}

module.exports = {
  synthesizeMulaw,
  streamElevenLabsMulaw,
  tonePcm16,
  elevenLabsVoiceId,
  elevenLabsModel,
  voiceSettings,
  DEFAULT_VOICE_ID,
  DEFAULT_MODEL,
};
