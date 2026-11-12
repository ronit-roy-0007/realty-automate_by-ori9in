'use strict';

const { decrypt } = require('../crypto');

async function loadVault(client, tenantId, provider) {
  const { rows } = await client.query(
    'SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider=$2',
    [tenantId, provider],
  );
  if (!rows[0]) return {};
  try { return JSON.parse(decrypt(rows[0].encrypted_payload)); } catch { return {}; }
}

function firstString(...values) {
  for (const value of values) {
    const text = String(value || '').trim();
    if (text) return text;
  }
  return '';
}

function mergeVoiceCredentials({ gemini = {}, deepgram = {}, eleven = {} } = {}) {
  const apiKey = firstString(
    gemini.api_key,
    gemini.gemini_api_key,
    process.env.GEMINI_API_KEY,
    process.env.USER_LLM_API_KEY,
  );
  return {
    api_key: apiKey,
    gemini_api_key: apiKey,
    model: firstString(gemini.model, process.env.GEMINI_MODEL),
    fallback_model: firstString(gemini.fallback_model, process.env.GEMINI_FALLBACK_MODEL),
    deepgram_api_key: firstString(deepgram.api_key, process.env.DEEPGRAM_API_KEY),
    elevenlabs_api_key: firstString(eleven.api_key, process.env.ELEVENLABS_API_KEY),
    elevenlabs_voice_id: firstString(eleven.voice_id, process.env.ELEVENLABS_VOICE_ID),
    elevenlabs_model: firstString(eleven.model, process.env.ELEVENLABS_MODEL),
    voice_name: firstString(gemini.voice_name, process.env.GEMINI_TTS_VOICE),
  };
}

async function loadVoiceCredentials(client, tenantId) {
  const [gemini, deepgram, eleven] = await Promise.all([
    loadVault(client, tenantId, 'gemini'),
    loadVault(client, tenantId, 'deepgram'),
    loadVault(client, tenantId, 'elevenlabs'),
  ]);
  return mergeVoiceCredentials({ gemini, deepgram, eleven });
}

module.exports = { loadVault, firstString, mergeVoiceCredentials, loadVoiceCredentials };
