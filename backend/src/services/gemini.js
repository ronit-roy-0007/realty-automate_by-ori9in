'use strict';

const {
  geminiApiKey,
  resolveGenerationModels,
  AUTH_STATUSES,
} = require('./geminiModels');
const { fetchWithTimeout, sleep } = require('../http');
const { extractDeterministicFacts } = require('./customerFacts');

const DEFAULT_TIMEOUT_MS = Math.max(3000, Number(process.env.GEMINI_TIMEOUT_MS || 20000));
const MAX_RETRIES = Math.max(0, Number(process.env.GEMINI_MAX_RETRIES || 2));
const RETRY_BASE_MS = Math.max(100, Number(process.env.GEMINI_RETRY_BASE_MS || 400));

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

function customerTextFromPrompt(prompt) {
  const text = String(prompt || '');
  const latest = text.match(/Latest (?:customer )?message:\s*(.*)$/im)?.[1];
  if (latest && latest.trim()) return latest.trim();
  const customer = text.match(/Customer text:\s*([\s\S]*)$/i)?.[1];
  if (customer && customer.trim()) return customer.trim();
  return text;
}

function demoConversationReply(prompt) {
  const latest = customerTextFromPrompt(prompt);
  const lower = latest.toLowerCase();
  const escalate = /\b(human|agent|manager|lawyer|attorney)\b/.test(lower);
  const facts = demoExtractedFacts(latest);
  let reply = 'Welcome! Are you looking to buy, sell, rent, or invest?';
  const hasCriteria = Boolean(facts.preferred_location || facts.budget_max || facts.bedrooms);

  if (facts.lead_intent === 'RENT') {
    reply = hasCriteria
      ? 'I can help you find a rental from our live inventory.'
      : 'I can help you find a rental from our live inventory. Which city and how many bedrooms do you need?';
  } else if (facts.lead_intent === 'BUY') {
    reply = hasCriteria
      ? 'I can help you buy from our current listings.'
      : 'I can help you buy from our current listings. What neighborhood and budget should I use?';
  } else if (facts.lead_intent === 'SELL') {
    reply = 'I can help you sell your property. I can schedule a complimentary valuation appointment with a listing specialist. Would that help?';
  } else if (facts.lead_intent === 'RENT_OUT') {
    reply = 'I can help you list a rental. Where is the property and what monthly rent are you hoping for?';
  } else if (facts.lead_intent === 'INVEST') {
    reply = 'I can connect you with an investment specialist. Which market and budget are you considering?';
  }
  if (escalate) reply = 'I will connect you with a licensed agent right away.';
  return {
    reply,
    escalate,
    escalation_reason: escalate ? 'customer_requested_human' : null,
    offer_appointment: facts.lead_intent === 'SELL',
    wants_listings: (facts.lead_intent === 'BUY' || facts.lead_intent === 'RENT') && Boolean(hasCriteria || /\b(?:show|recommend|listing|property|home|house|condo|apartment|available|viewing)\b/i.test(latest)),
    facts,
  };
}

function demoExtractedFacts(prompt) {
  const text = customerTextFromPrompt(prompt);
  const deterministic = extractDeterministicFacts(text);
  const lower = text.toLowerCase();

  const condition = /excellent/.test(lower) ? 'excellent' : /needs work|fixer/.test(lower) ? 'needs_work' : /fair/.test(lower) ? 'fair' : /good condition|good shape/.test(lower) ? 'good' : null;
  const strategy = /fix and flip|flip/.test(lower) ? 'fix_and_flip'
    : /buy and hold|hold/.test(lower) ? 'buy_and_hold'
      : /short[- ]term|airbnb/.test(lower) ? 'short_term_rental'
        : /1031/.test(lower) ? '1031_exchange'
          : null;

  return {
    lead_intent: deterministic.lead_intent || 'UNKNOWN',
    buying_intent: deterministic.buying_intent || null,
    timeline: deterministic.timeline || null,
    purchase_timeline: deterministic.purchase_timeline || deterministic.timeline || null,
    budget_min: deterministic.budget_min ?? null,
    budget_max: deterministic.budget_max ?? null,
    preferred_location: deterministic.preferred_location || null,
    property_type: deterministic.property_type || null,
    bedrooms: deterministic.bedrooms ?? null,
    bathrooms: deterministic.bathrooms ?? null,
    financial_readiness: deterministic.financial_readiness || null,
    decision_readiness: deterministic.decision_readiness || (/viewing|ready to buy/.test(lower) ? 'ready_for_viewing' : null),
    estimated_value: deterministic.estimated_value ?? null,
    expected_selling_price: deterministic.expected_selling_price ?? null,
    property_condition: condition,
    ownership_readiness: /ready to list|list now/.test(lower) ? 'ready_to_list' : null,
    expected_rent: deterministic.expected_rent ?? null,
    availability_date: null,
    lease_duration: /12[- ]month|year/.test(lower) ? '12_months' : null,
    move_in_date: null,
    investment_strategy: strategy,
    investment_horizon: /5 year|five year/.test(lower) ? '5_years' : null,
    investment_objectives: /cash flow/.test(lower) ? 'cash_flow' : /appreciation/.test(lower) ? 'appreciation' : null,
    known_facts: [],
    unknown_fields: [],
    evidence: ['demo_mode_extraction'],
    confidence: 0.85,
    needs_human_review: false,
  };
}

function parseModelJson(raw) {
  let text = String(raw || '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    try { text = JSON.parse(text); } catch { /* keep original */ }
  }
  if (typeof text === 'string') {
    text = text.replace(/\\n/g, '\n').replace(/\\"/g, '"').trim();
  }
  try {
    if (typeof text === 'object' && text) return text;
    return JSON.parse(text);
  } catch {
    const start = String(text).indexOf('{');
    const end = String(text).lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(String(text).slice(start, end + 1)); } catch { return null; }
    }
    return null;
  }
}

function candidateText(body) {
  const parts = body?.candidates?.[0]?.content?.parts || [];
  return parts.map((part) => part.text || '').join('');
}

function shouldRetry(status, code, name) {
  if (name === 'AbortError' || code === 'FETCH_TIMEOUT' || code === 'GEMINI_TIMEOUT') return true;
  if (code === 'GEMINI_EMPTY' || code === 'GEMINI_PARSE') return true;
  if (Number(status) === 429) return true;
  return Number(status) >= 500;
}

function shouldFallback(status, code, name) {
  if (AUTH_STATUSES.has(Number(status))) return false;
  if (code === 'GEMINI_AUTH') return false;
  if (code === 'GEMINI_QUOTA' || Number(status) === 429) return true;
  if (code === 'GEMINI_EMPTY' || code === 'GEMINI_PARSE') return true;
  if (name === 'AbortError' || code === 'FETCH_TIMEOUT' || code === 'GEMINI_TIMEOUT') return true;
  if (Number(status) === 404) return true;
  return Number(status) >= 500;
}

async function classifyGeminiResponse(response) {
  if (AUTH_STATUSES.has(response.status)) {
    const err = new Error(`Gemini authentication failed (HTTP ${response.status})`);
    err.code = 'GEMINI_AUTH';
    err.status = response.status;
    throw err;
  }
  if (response.status === 429) {
    const err = new Error('Gemini quota or rate limit');
    err.code = 'GEMINI_QUOTA';
    err.status = 429;
    throw err;
  }
  if (!response.ok) {
    const text = await response.text();
    const err = new Error(`Gemini HTTP ${response.status}: ${text.slice(0, 400)}`);
    err.code = 'GEMINI_HTTP';
    err.status = response.status;
    throw err;
  }
}

function timeoutError(error) {
  if (error && (error.name === 'AbortError' || error.code === 'FETCH_TIMEOUT')) {
    const err = new Error('Gemini request timed out');
    err.code = 'GEMINI_TIMEOUT';
    err.name = 'AbortError';
    err.cause = error;
    return err;
  }
  return error;
}

async function postGenerate({ apiKey, model, prompt, temperature, json, signal, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const generationConfig = { temperature };
  if (json) generationConfig.responseMimeType = 'application/json';
  let response;
  try {
    response = await fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig,
      }),
      signal,
      timeout: timeoutMs,
    });
  } catch (error) {
    throw timeoutError(error);
  }
  await classifyGeminiResponse(response);
  return response.json();
}

async function withRetries(fn, { signal } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    if (signal?.aborted) {
      const err = new Error('Gemini request aborted');
      err.name = 'AbortError';
      throw err;
    }
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (error.name === 'AbortError' && error.code !== 'GEMINI_TIMEOUT' && error.code !== 'FETCH_TIMEOUT') throw error;
      if (!shouldRetry(error.status, error.code, error.name) || attempt >= MAX_RETRIES) throw error;
      const delay = RETRY_BASE_MS * (2 ** attempt);
      await sleep(delay, signal);
    }
  }
  throw lastError || new Error('Gemini request failed');
}

async function generateJson({ apiKey, model, fallbackModel, prompt, temperature = 0.2 }) {
  if (demoModeEnabled()) {
    if (/Return JSON: \{"reply"/i.test(prompt) || /helpful real-estate assistant/i.test(prompt) || /AI receptionist and sales assistant/i.test(prompt)) {
      return demoConversationReply(prompt);
    }
    return demoExtractedFacts(prompt);
  }
  const key = geminiApiKey(apiKey);
  if (!key) {
    const err = new Error('Gemini API key is not configured');
    err.code = 'GEMINI_NOT_CONFIGURED';
    throw err;
  }
  const models = resolveGenerationModels(model, fallbackModel);
  if (!models.length) {
    const err = new Error('GEMINI_MODEL is not configured. Set GEMINI_MODEL after discovering accessible models.');
    err.code = 'GEMINI_MODEL_UNSET';
    throw err;
  }
  let lastError = null;
  for (const chosen of models) {
    try {
      const parsed = await withRetries(async () => {
        const body = await postGenerate({
          apiKey: key,
          model: chosen,
          prompt,
          temperature,
          json: true,
        });
        const raw = candidateText(body);
        if (!raw) {
          const empty = new Error('Gemini returned no response text');
          empty.code = 'GEMINI_EMPTY';
          throw empty;
        }
        const value = parseModelJson(raw);
        if (value) return value;
        const parseErr = new Error('Gemini response was not valid JSON');
        parseErr.code = 'GEMINI_PARSE';
        throw parseErr;
      });
      return parsed;
    } catch (error) {
      lastError = error;
      if (!shouldFallback(error.status, error.code, error.name)) throw error;
    }
  }
  throw lastError || new Error('Gemini request failed');
}

async function generateText({ apiKey, model, fallbackModel, prompt, temperature = 0.3 }) {
  if (demoModeEnabled()) {
    const demo = demoConversationReply(prompt);
    return demo.reply;
  }
  const key = geminiApiKey(apiKey);
  if (!key) {
    const err = new Error('Gemini API key is not configured');
    err.code = 'GEMINI_NOT_CONFIGURED';
    throw err;
  }
  const models = resolveGenerationModels(model, fallbackModel);
  if (!models.length) {
    const err = new Error('GEMINI_MODEL is not configured');
    err.code = 'GEMINI_MODEL_UNSET';
    throw err;
  }
  let lastError = null;
  for (const chosen of models) {
    try {
      const raw = await withRetries(async () => {
        const body = await postGenerate({
          apiKey: key,
          model: chosen,
          prompt,
          temperature,
          json: false,
        });
        const text = candidateText(body).trim();
        if (text) return text;
        const empty = new Error('Gemini returned no response text');
        empty.code = 'GEMINI_EMPTY';
        throw empty;
      });
      return raw;
    } catch (error) {
      lastError = error;
      if (!shouldFallback(error.status, error.code, error.name)) throw error;
    }
  }
  throw lastError || new Error('Gemini request failed');
}

async function streamGenerateText({
  apiKey,
  model,
  fallbackModel,
  prompt,
  temperature = 0.3,
  signal,
  onDelta,
}) {
  if (demoModeEnabled()) {
    const reply = demoConversationReply(prompt).reply;
    if (onDelta) onDelta(reply);
    return reply;
  }
  const key = geminiApiKey(apiKey);
  if (!key) {
    const err = new Error('Gemini API key is not configured');
    err.code = 'GEMINI_NOT_CONFIGURED';
    throw err;
  }
  const models = resolveGenerationModels(model, fallbackModel);
  if (!models.length) {
    const err = new Error('GEMINI_MODEL is not configured');
    err.code = 'GEMINI_MODEL_UNSET';
    throw err;
  }
  let lastError = null;
  for (const chosen of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(chosen)}:streamGenerateContent?alt=sse`;
    let response;
    try {
      response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature, maxOutputTokens: 256 },
        }),
        signal,
        timeout: DEFAULT_TIMEOUT_MS,
      });
    } catch (error) {
      if (error.name === 'AbortError' && error.code !== 'FETCH_TIMEOUT' && error.code !== 'GEMINI_TIMEOUT') throw error;
      lastError = timeoutError(error);
      if (!shouldFallback(lastError.status, lastError.code, lastError.name)) throw lastError;
      continue;
    }
    try {
      await classifyGeminiResponse(response);
    } catch (error) {
      lastError = error;
      if (!shouldFallback(error.status, error.code, error.name)) throw error;
      continue;
    }
    if (!response.body) {
      const body = await response.json();
      const raw = candidateText(body);
      if (raw && onDelta) onDelta(raw);
      return raw;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let assembled = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const json = JSON.parse(payload);
          const chunk = candidateText(json);
          if (chunk) {
            assembled += chunk;
            if (onDelta) onDelta(chunk);
          }
        } catch { /* ignore malformed SSE */ }
      }
    }
    if (assembled.trim()) return assembled.trim();
    lastError = new Error('Gemini stream returned no text');
    lastError.code = 'GEMINI_EMPTY';
  }
  throw lastError || new Error('Gemini stream failed');
}

module.exports = {
  generateJson,
  generateText,
  streamGenerateText,
  parseModelJson,
  demoModeEnabled,
  demoConversationReply,
  demoExtractedFacts,
  shouldFallback,
  shouldRetry,
};
