'use strict';

const { fetchWithTimeout } = require('../http');

const FLASH_NAME = /flash/i;
const EXCLUDE_NAME = /tts|image|embed|aqa|gemma|computer-use|robotics|learnlm/i;
const AUTH_STATUSES = new Set([400, 401, 403]);
const MODELS_TIMEOUT_MS = Math.max(3000, Number(process.env.GEMINI_TIMEOUT_MS || 15000));

function geminiApiKey(explicit) {
  if (explicit !== undefined) return String(explicit || '').trim();
  return String(
    process.env.GEMINI_API_KEY
    || process.env.USER_LLM_API_KEY
    || '',
  ).trim();
}

function configuredPrimary(explicit) {
  return String(explicit || process.env.GEMINI_MODEL || '').trim();
}

function configuredFallback() {
  return String(process.env.GEMINI_FALLBACK_MODEL || '').trim();
}

function shortModelName(name) {
  return String(name || '').replace(/^models\//, '');
}

function isGenerateContentModel(model) {
  const methods = model.supportedGenerationMethods || model.supported_generation_methods || [];
  if (!methods.length) return true;
  return methods.includes('generateContent') || methods.includes('streamGenerateContent');
}

function rankFlashModels(models) {
  return models
    .map((model) => {
      const name = shortModelName(model.name);
      const display = model.displayName || model.display_name || name;
      return { ...model, id: name, displayName: display };
    })
    .filter((model) => model.id && isGenerateContentModel(model))
    .filter((model) => FLASH_NAME.test(model.id) || FLASH_NAME.test(model.displayName))
    .filter((model) => !EXCLUDE_NAME.test(model.id))
    .sort((a, b) => {
      const score = (item) => {
        let n = 0;
        if (/flash-lite/i.test(item.id)) n += 30;
        if (/-latest$/i.test(item.id)) n += 12;
        if (/flash/i.test(item.id)) n += 20;
        if (/preview|exp/i.test(item.id)) n -= 10;
        if (/1\.5/.test(item.id)) n += 5;
        if (/2\.0/.test(item.id)) n += 6;
        if (/2\.5/.test(item.id)) n += 10;
        return n;
      };
      return score(b) - score(a);
    });
}

async function listGeminiModels(apiKey) {
  const key = geminiApiKey(apiKey);
  if (!key) {
    const err = new Error('Gemini API key is not configured');
    err.code = 'GEMINI_NOT_CONFIGURED';
    throw err;
  }
  const url = 'https://generativelanguage.googleapis.com/v1beta/models';
  const response = await fetchWithTimeout(url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'x-goog-api-key': key,
    },
  }, MODELS_TIMEOUT_MS);
  if (AUTH_STATUSES.has(response.status)) {
    const err = new Error(`Gemini authentication failed (HTTP ${response.status})`);
    err.code = 'GEMINI_AUTH';
    err.status = response.status;
    throw err;
  }
  if (!response.ok) {
    const text = await response.text();
    const err = new Error(`Gemini models HTTP ${response.status}: ${text.slice(0, 400)}`);
    err.code = 'GEMINI_HTTP';
    err.status = response.status;
    throw err;
  }
  const body = await response.json();
  return Array.isArray(body.models) ? body.models : [];
}

async function probeModel({ apiKey, model, mode = 'generate' }) {
  const key = geminiApiKey(apiKey);
  const id = shortModelName(model);
  if (!key || !id) return { ok: false, model: id, reason: 'missing_key_or_model' };
  const method = mode === 'stream' ? 'streamGenerateContent' : 'generateContent';
  const query = mode === 'stream' ? '?alt=sse' : '';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(id)}:${method}${query}`;
  const payload = {
    contents: [{ parts: [{ text: 'Reply with the single word ok.' }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 16 },
  };
  let response;
  try {
    response = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': key,
      },
      body: JSON.stringify(payload),
    }, MODELS_TIMEOUT_MS);
  } catch (error) {
    return { ok: false, model: id, reason: 'network', message: error.message };
  }
  if (AUTH_STATUSES.has(response.status)) {
    return { ok: false, model: id, reason: 'auth', status: response.status };
  }
  if (response.status === 429) {
    return { ok: false, model: id, reason: 'quota', status: 429 };
  }
  if (!response.ok) {
    const text = await response.text();
    return { ok: false, model: id, reason: 'http', status: response.status, message: text.slice(0, 240) };
  }
  return { ok: true, model: id, mode };
}

async function discoverAccessibleModels({ apiKey, probe = true } = {}) {
  const models = await listGeminiModels(apiKey);
  const flash = rankFlashModels(models);
  const summary = {
    discovered_at: new Date().toISOString(),
    total: models.length,
    flash_candidates: flash.map((item) => item.id),
    selected: configuredPrimary() || null,
    fallback: configuredFallback() || null,
    probes: [],
    limitations: [],
  };
  if (!flash.length) {
    summary.limitations.push('No Flash generateContent models were returned by the Models API for this key.');
    return summary;
  }
  if (!probe) {
    summary.selected = configuredPrimary() || flash[0].id;
    summary.fallback = configuredFallback() || flash[1]?.id || null;
    return summary;
  }
  const usable = [];
  for (const candidate of flash.slice(0, 8)) {
    const result = await probeModel({ apiKey, model: candidate.id, mode: 'generate' });
    summary.probes.push(result);
    if (result.reason === 'auth') {
      summary.limitations.push('Authentication failed; no further model probes were attempted.');
      break;
    }
    if (result.reason === 'quota') {
      summary.limitations.push(`Quota/rate-limit on ${candidate.id}; not retried.`);
      continue;
    }
    if (result.ok) usable.push(candidate.id);
  }
  if (!configuredPrimary() && usable[0]) summary.selected = usable[0];
  if (!configuredFallback() && usable[1] && usable[1] !== summary.selected) summary.fallback = usable[1];
  if (!usable.length) summary.limitations.push('No probed Flash model accepted generateContent for this key.');
  return summary;
}

function resolveGenerationModels(explicitModel, explicitFallback) {
  const primary = configuredPrimary(explicitModel);
  const fallback = String(explicitFallback || configuredFallback() || '').trim();
  const models = [];
  if (primary) models.push(primary);
  if (fallback && fallback !== primary) models.push(fallback);
  return models;
}

module.exports = {
  geminiApiKey,
  configuredPrimary,
  configuredFallback,
  shortModelName,
  rankFlashModels,
  listGeminiModels,
  probeModel,
  discoverAccessibleModels,
  resolveGenerationModels,
  AUTH_STATUSES,
};
