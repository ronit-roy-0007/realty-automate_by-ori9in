'use strict';

const { query } = require('../db');
const { loadVault } = require('./credentials');
const { geminiApiKey } = require('./geminiModels');
const { fetchWithTimeout } = require('../http');
const { googleAccessToken } = require('./calendar');

const STATUS = Object.freeze({
  NOT_CONFIGURED: 'not_configured',
  CONFIGURED: 'configured',
  AUTH_VERIFIED: 'authentication_verified',
  OPERATIONAL: 'operational',
  TEMPORARILY_UNAVAILABLE: 'temporarily_unavailable',
  FAILED: 'failed',
});

const CACHE_MS = Math.max(15_000, Number(process.env.HEALTH_CACHE_MS || 60_000));
const PROBE_TIMEOUT_MS = 8000;
const cache = new Map();

function entry({ status, configured = false, message = null, checkedAt = new Date().toISOString(), details = null }) {
  return {
    status,
    configured: Boolean(configured),
    message,
    checked_at: checkedAt,
    details,
  };
}

function fromPresence(configured, label) {
  if (!configured) return entry({ status: STATUS.NOT_CONFIGURED, configured: false, message: `${label} is not configured` });
  return entry({ status: STATUS.CONFIGURED, configured: true, message: `${label} credentials are stored. Live operation is not verified on this check.` });
}

function classifyHttpFailure(error, label) {
  const timeout = error && (error.code === 'FETCH_TIMEOUT' || error.name === 'AbortError');
  return entry({
    status: timeout ? STATUS.TEMPORARILY_UNAVAILABLE : STATUS.FAILED,
    configured: true,
    message: timeout ? `${label} health check timed out` : `${label} health check failed`,
  });
}

function authFailed(label, status) {
  return entry({ status: STATUS.FAILED, configured: true, message: `${label} authentication failed (HTTP ${status})` });
}

function temporarilyUnavailable(label, reason) {
  return entry({ status: STATUS.TEMPORARILY_UNAVAILABLE, configured: true, message: `${label} ${reason}` });
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

async function checkPostgres() {
  try {
    await query('SELECT 1 AS ok');
    return entry({ status: STATUS.OPERATIONAL, configured: true, message: 'PostgreSQL accepted a connection' });
  } catch (error) {
    return entry({
      status: STATUS.FAILED,
      configured: true,
      message: 'PostgreSQL is unreachable',
      details: String(error.message || error).slice(0, 180),
    });
  }
}

async function checkGemini({ apiKey, probe }) {
  const key = geminiApiKey(apiKey);
  if (!key) return fromPresence(false, 'Gemini');
  if (!probe) return fromPresence(true, 'Gemini');
  try {
    const response = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`,
      { method: 'GET', headers: { Accept: 'application/json' } },
      PROBE_TIMEOUT_MS,
    );
    if ([400, 401, 403].includes(response.status)) return authFailed('Gemini', response.status);
    if (response.status === 429) return temporarilyUnavailable('Gemini', 'quota or rate limit');
    if (!response.ok) return temporarilyUnavailable('Gemini', `HTTP ${response.status}`);
    const body = await safeJson(response);
    const count = Array.isArray(body.models) ? body.models.length : 0;
    return entry({
      status: STATUS.AUTH_VERIFIED,
      configured: true,
      message: `Gemini Models API accepted this key (${count} models listed). generateContent was not probed.`,
    });
  } catch (error) {
    return classifyHttpFailure(error, 'Gemini');
  }
}

async function checkTwilio({ credentials = null, probe } = {}) {
  const explicit = credentials !== null && credentials !== undefined;
  const accountSid = String(credentials?.account_sid !== undefined ? credentials.account_sid : (explicit ? '' : (process.env.TWILIO_ACCOUNT_SID || ''))).trim();
  const authToken = String(credentials?.auth_token !== undefined ? credentials.auth_token : (explicit ? '' : (process.env.TWILIO_AUTH_TOKEN || ''))).trim();
  if (!accountSid && !authToken) return fromPresence(false, 'Twilio');
  if (!accountSid || !authToken) {
    return entry({
      status: STATUS.CONFIGURED,
      configured: true,
      message: 'Twilio credentials are incomplete. Account SID and Auth Token are both required to verify authentication.',
    });
  }
  if (!probe) return fromPresence(true, 'Twilio');
  try {
    const response = await fetchWithTimeout(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}.json`,
      {
        method: 'GET',
        headers: { Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}` },
      },
      PROBE_TIMEOUT_MS,
    );
    if ([401, 403].includes(response.status)) return authFailed('Twilio', response.status);
    if (response.status === 429) return temporarilyUnavailable('Twilio', 'rate limit');
    if (!response.ok) return temporarilyUnavailable('Twilio', `HTTP ${response.status}`);
    return entry({
      status: STATUS.AUTH_VERIFIED,
      configured: true,
      message: 'Twilio Account API accepted these credentials. PSTN, SMS, and WhatsApp delivery were not probed.',
    });
  } catch (error) {
    return classifyHttpFailure(error, 'Twilio');
  }
}

async function checkMetaWhatsApp({ credentials = {}, probe }) {
  const token = String(credentials.access_token || '').trim();
  const phoneNumberId = String(credentials.phone_number_id || '').trim();
  const graphVersion = String(credentials.graph_version || 'v21.0').trim() || 'v21.0';
  const envSecret = Boolean(String(process.env.META_APP_SECRET || '').trim());
  if (!token && !phoneNumberId && !envSecret) return fromPresence(false, 'Meta WhatsApp');
  if (!token || !phoneNumberId) {
    return entry({
      status: STATUS.CONFIGURED,
      configured: true,
      message: envSecret
        ? 'Meta app secret is present for webhook signatures. Cloud API token and phone number ID are required to verify authentication.'
        : 'Meta WhatsApp credentials are incomplete. Access token and phone number ID are required to verify authentication.',
    });
  }
  if (!probe) return fromPresence(true, 'Meta WhatsApp');
  try {
    const url = `https://graph.facebook.com/${encodeURIComponent(graphVersion)}/${encodeURIComponent(phoneNumberId)}?fields=id,display_phone_number`;
    const response = await fetchWithTimeout(
      url,
      { method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } },
      PROBE_TIMEOUT_MS,
    );
    if ([400, 401, 403].includes(response.status)) return authFailed('Meta WhatsApp', response.status);
    if (response.status === 429) return temporarilyUnavailable('Meta WhatsApp', 'rate limit');
    if (!response.ok) return temporarilyUnavailable('Meta WhatsApp', `HTTP ${response.status}`);
    return entry({
      status: STATUS.AUTH_VERIFIED,
      configured: true,
      message: 'Meta Graph API accepted this phone-number token. Outbound delivery was not probed.',
    });
  } catch (error) {
    return classifyHttpFailure(error, 'Meta WhatsApp');
  }
}

async function checkDeepgram({ credentials = {}, probe }) {
  const key = String(credentials.api_key || process.env.DEEPGRAM_API_KEY || '').trim();
  if (!key) return fromPresence(false, 'Deepgram');
  if (!probe) return fromPresence(true, 'Deepgram');
  try {
    const response = await fetchWithTimeout(
      'https://api.deepgram.com/v1/projects',
      { method: 'GET', headers: { Authorization: `Token ${key}`, Accept: 'application/json' } },
      PROBE_TIMEOUT_MS,
    );
    if ([401, 403].includes(response.status)) return authFailed('Deepgram', response.status);
    if (response.status === 429) return temporarilyUnavailable('Deepgram', 'rate limit');
    if (!response.ok) return temporarilyUnavailable('Deepgram', `HTTP ${response.status}`);
    return entry({
      status: STATUS.AUTH_VERIFIED,
      configured: true,
      message: 'Deepgram Projects API accepted this key. Flux streaming STT was not probed.',
    });
  } catch (error) {
    return classifyHttpFailure(error, 'Deepgram');
  }
}

async function checkElevenLabs({ credentials = {}, probe }) {
  const key = String(credentials.api_key || process.env.ELEVENLABS_API_KEY || '').trim();
  if (!key) return fromPresence(false, 'ElevenLabs');
  if (!probe) return fromPresence(true, 'ElevenLabs');
  try {
    const response = await fetchWithTimeout(
      'https://api.elevenlabs.io/v1/user',
      { method: 'GET', headers: { 'xi-api-key': key, Accept: 'application/json' } },
      PROBE_TIMEOUT_MS,
    );
    if ([401, 403].includes(response.status)) return authFailed('ElevenLabs', response.status);
    if (response.status === 429) return temporarilyUnavailable('ElevenLabs', 'rate limit');
    if (!response.ok) return temporarilyUnavailable('ElevenLabs', `HTTP ${response.status}`);
    return entry({
      status: STATUS.AUTH_VERIFIED,
      configured: true,
      message: 'ElevenLabs user API accepted this key. Flash TTS streaming was not probed.',
    });
  } catch (error) {
    return classifyHttpFailure(error, 'ElevenLabs');
  }
}

async function checkGoogleCalendar({ credentials = {}, probe }) {
  const clientId = String(credentials.client_id || '').trim();
  const clientSecret = String(credentials.client_secret || '').trim();
  const refreshToken = String(credentials.refresh_token || '').trim();
  if (!clientId && !clientSecret && !refreshToken && !credentials.calendar_id) {
    return fromPresence(false, 'Google Calendar');
  }
  if (!clientId || !clientSecret || !refreshToken) {
    return entry({
      status: STATUS.CONFIGURED,
      configured: true,
      message: 'Google Calendar credentials are incomplete. OAuth client ID, client secret, and refresh token are required to verify authentication.',
    });
  }
  if (!probe) return fromPresence(true, 'Google Calendar');
  try {
    const token = await googleAccessToken({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
    });
    if (!token) {
      return entry({
        status: STATUS.FAILED,
        configured: true,
        message: 'Google Calendar OAuth refresh failed. The refresh token was rejected or the token endpoint was unreachable.',
      });
    }
    return entry({
      status: STATUS.AUTH_VERIFIED,
      configured: true,
      message: 'Google OAuth refresh succeeded. Free/busy and event insert were not probed.',
    });
  } catch (error) {
    return classifyHttpFailure(error, 'Google Calendar');
  }
}

async function checkResend({ probe }) {
  const key = String(process.env.RESEND_API_KEY || '').trim();
  if (!key) return fromPresence(false, 'Resend');
  if (!probe) return fromPresence(true, 'Resend');
  try {
    const response = await fetchWithTimeout(
      'https://api.resend.com/domains',
      { method: 'GET', headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } },
      PROBE_TIMEOUT_MS,
    );
    if ([401, 403].includes(response.status)) return authFailed('Resend', response.status);
    if (response.status === 429) return temporarilyUnavailable('Resend', 'rate limit');
    if (!response.ok) return temporarilyUnavailable('Resend', `HTTP ${response.status}`);
    return entry({
      status: STATUS.AUTH_VERIFIED,
      configured: true,
      message: 'Resend API accepted this key. Outbound email send was not probed.',
    });
  } catch (error) {
    return classifyHttpFailure(error, 'Resend');
  }
}

function checkN8n() {
  const configured = Boolean(String(process.env.N8N_EDITOR_BASE_URL || '').trim());
  if (!configured) return fromPresence(false, 'n8n');
  return entry({
    status: STATUS.CONFIGURED,
    configured: true,
    message: 'n8n editor URL is set. n8n is optional and is not treated as operational from this check.',
  });
}

function vaultOrEnv(vaultRows, provider, envKeys) {
  const stored = vaultRows.some((row) => row.provider === provider);
  const fromEnv = envKeys.some((key) => Boolean(String(process.env[key] || '').trim()));
  return stored || fromEnv;
}

async function buildProviderHealth({ client, tenantId, probe = false } = {}) {
  const vault = client && tenantId
    ? await client.query('SELECT provider FROM credential_vault WHERE tenant_id=$1', [tenantId])
    : { rows: [] };
  const rows = vault.rows || [];
  const load = async (provider) => (client && tenantId ? loadVault(client, tenantId, provider) : {});
  const [geminiVault, twilioVault, metaVault, calendarVault, deepgramVault, elevenVault] = await Promise.all([
    load('gemini'),
    load('twilio'),
    load('whatsapp'),
    load('google_calendar'),
    load('deepgram'),
    load('elevenlabs'),
  ]);

  const [postgresql, gemini, twilio, whatsapp, google_calendar, deepgram, elevenlabs, resend] = await Promise.all([
    checkPostgres(),
    checkGemini({ apiKey: geminiVault.api_key, probe }),
    checkTwilio({ credentials: twilioVault, probe }),
    checkMetaWhatsApp({ credentials: metaVault, probe }),
    checkGoogleCalendar({ credentials: calendarVault, probe }),
    checkDeepgram({ credentials: deepgramVault, probe }),
    checkElevenLabs({ credentials: elevenVault, probe }),
    checkResend({ probe }),
  ]);

  return {
    postgresql,
    gemini,
    twilio,
    whatsapp,
    google_calendar,
    deepgram,
    elevenlabs,
    resend,
    n8n: checkN8n(),
    probed: Boolean(probe),
    note: probe
      ? 'Authentication probes ran. AUTHENTICATION VERIFIED is not OPERATIONAL. Live PSTN, WhatsApp delivery, generateContent, STT/TTS streams, and calendar insert were not claimed.'
      : 'Presence only. Stored or env credentials are CONFIGURED, not authenticated. Use Verify authentication to probe providers.',
  };
}

function clearHealthCache(tenantId) {
  if (!tenantId) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(`${tenantId}:`)) cache.delete(key);
  }
}

async function getCachedHealth({ client, tenantId, probe = false, force = false } = {}) {
  const key = `${tenantId || 'global'}:${probe ? 'probe' : 'presence'}`;
  if (force) cache.delete(key);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await buildProviderHealth({ client, tenantId, probe });
  cache.set(key, { at: Date.now(), value });
  return value;
}

module.exports = {
  STATUS,
  entry,
  fromPresence,
  checkPostgres,
  checkGemini,
  checkTwilio,
  checkMetaWhatsApp,
  checkDeepgram,
  checkElevenLabs,
  checkGoogleCalendar,
  checkResend,
  checkN8n,
  vaultOrEnv,
  buildProviderHealth,
  getCachedHealth,
  clearHealthCache,
};
