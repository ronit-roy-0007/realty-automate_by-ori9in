'use strict';

const crypto = require('node:crypto');
const { fetchWithTimeout } = require('../http');

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

function demoSid(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function timingSafeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function twilioSignature({ authToken, url, params }) {
  const data = Object.keys(params || {}).sort().reduce((acc, key) => acc + key + params[key], url);
  return crypto.createHmac('sha1', authToken).update(data).digest('base64');
}

function verifyTwilioSignature({ authToken, url, params, signature }) {
  if (!authToken || !signature) return false;
  return timingSafeEqual(twilioSignature({ authToken, url, params }), signature);
}

function twilioRequestUrl(req) {
  const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || 'https').split(',')[0].trim();
  const host = req?.headers?.['x-forwarded-host'] || (typeof req?.get === 'function' ? req.get('host') : null) || req?.headers?.host || '';
  const path = req?.originalUrl || req?.url || '';
  return `${proto}://${host}${path}`;
}

function verifyMetaSignature({ appSecret, payload, signature }) {
  if (!appSecret || !signature) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(payload).digest('hex');
  return timingSafeEqual(expected, signature);
}

async function sendTwilio({ accountSid, authToken, from, to, body, channel }) {
  if (demoModeEnabled() && String(process.env.LIVE_DELIVERY || '').toLowerCase() !== 'true') return demoSid('SM');
  if (!accountSid || !authToken || !from || !to) {
    throw new Error('Twilio is not fully configured');
  }
  const prefix = channel === 'whatsapp' ? 'whatsapp:' : '';
  const params = new URLSearchParams({
    From: `${prefix}${from.replace(/^whatsapp:/, '')}`,
    To: `${prefix}${to.replace(/^whatsapp:/, '')}`,
    Body: body,
  });
  const response = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params,
    timeout: 15000,
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.message || `Twilio HTTP ${response.status}`);
  return json.sid;
}

async function sendMeta({ phoneNumberId, accessToken, to, body, graphVersion }) {
  if (demoModeEnabled() && String(process.env.LIVE_DELIVERY || '').toLowerCase() !== 'true') return demoSid('wamid');
  if (!phoneNumberId || !accessToken || !to) throw new Error('Meta WhatsApp is not fully configured');
  const version = graphVersion || 'v21.0';
  const response = await fetchWithTimeout(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    timeout: 15000,
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: String(to).replace(/^\+/, ''),
      type: 'text',
      text: { body },
    }),
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error?.message || `Meta HTTP ${response.status}`);
  return json.messages?.[0]?.id || null;
}

function xmlEscape(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function twimlSay(text) {
  const safe = xmlEscape(text || 'Thank you for calling. Please leave a message after the tone.');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna">${safe}</Say><Pause length="1"/><Say voice="Polly.Joanna">A licensed agent will follow up shortly. Goodbye.</Say></Response>`;
}

function twimlGather({ prompt, action, language = 'en-US', hints = 'buy, sell, rent, invest, appointment, agent' }) {
  const safe = xmlEscape(prompt || 'How can I help you today?');
  const act = xmlEscape(action);
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" action="${act}" method="POST" speechTimeout="auto" timeout="4" bargeIn="true" language="${xmlEscape(language)}" hints="${xmlEscape(hints)}"><Say voice="Polly.Joanna">${safe}</Say></Gather><Redirect method="POST">${act}</Redirect></Response>`;
}

function twimlDial({ number, action, timeout = 20 }) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial timeout="${Number(timeout) || 20}" action="${xmlEscape(action)}" callerId=""><Number>${xmlEscape(number)}</Number></Dial></Response>`
    .replace(' callerId=""', '');
}

function twimlHangup(text) {
  const safe = xmlEscape(text || 'Thank you for calling. Goodbye.');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna">${safe}</Say><Hangup/></Response>`;
}

function twimlStream({ streamUrl, greeting, parameters = {} }) {
  const params = Object.entries(parameters)
    .map(([key, value]) => `<Parameter name="${xmlEscape(key)}" value="${xmlEscape(value)}" />`)
    .join('');
  const say = greeting ? `<Say voice="Polly.Joanna">${xmlEscape(greeting)}</Say>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${say}<Connect><Stream url="${xmlEscape(streamUrl)}">${params}</Stream></Connect></Response>`;
}

function twimlVoicemail(text) {
  const safe = xmlEscape(text || 'Please leave a message after the tone.');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna">${safe}</Say><Record maxLength="90" playBeep="true" trim="trim-silence"/><Hangup/></Response>`;
}

async function getTwilioMessageStatus({ accountSid, authToken, sid }) {
  if (!accountSid || !authToken || !sid) return null;
  if (demoModeEnabled()) {
    if (String(sid).startsWith('demo_')) return { status: 'delivered', sid };
    return { status: 'queued', sid };
  }
  const response = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages/${sid}.json`, {
    headers: { Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}` },
    timeout: 10000,
  });
  if (!response.ok) return null;
  const json = await response.json();
  return { status: json.status, sid: json.sid, errorCode: json.error_code || null };
}

function mapTwilioMessageStatus(status) {
  const raw = String(status || '').toLowerCase();
  if (['delivered', 'sent', 'read'].includes(raw)) return 'sent';
  if (['queued', 'accepted', 'sending', 'scheduled'].includes(raw)) return 'queued';
  if (['failed', 'undelivered', 'canceled', 'cancelled'].includes(raw)) return 'failed';
  return 'queued';
}

function mapMetaDeliveryStatus(status) {
  const raw = String(status || '').toLowerCase();
  if (raw === 'read') return 'read';
  if (raw === 'delivered') return 'delivered';
  if (raw === 'sent') return 'sent';
  if (raw === 'failed' || raw === 'undelivered') return 'failed';
  if (raw === 'deleted') return 'undeliverable';
  return 'queued';
}

async function placeTwilioCall({ accountSid, authToken, from, to, twimlUrl, twiml, statusCallback }) {
  if (demoModeEnabled()) return demoSid('CA');
  if (!accountSid || !authToken || !from || !to) {
    throw new Error('Twilio voice is not fully configured');
  }
  const params = new URLSearchParams({ From: from, To: to });
  if (twimlUrl) params.set('Url', twimlUrl);
  else if (twiml) params.set('Twiml', twiml);
  else params.set('Twiml', twimlSay('Thank you for calling. A licensed agent will follow up shortly.'));
  if (statusCallback) {
    params.set('StatusCallback', statusCallback);
    params.set('StatusCallbackEvent', 'initiated ringing answered completed');
  }
  const response = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Calls.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    timeout: 15000,
    body: params,
  });
  const json = await response.json();
  if (!response.ok) throw new Error(json.message || `Twilio Call HTTP ${response.status}`);
  return json.sid;
}

module.exports = {
  sendTwilio,
  sendMeta,
  verifyTwilioSignature,
  twilioRequestUrl,
  verifyMetaSignature,
  twilioSignature,
  twimlSay,
  twimlGather,
  twimlDial,
  twimlHangup,
  twimlStream,
  twimlVoicemail,
  xmlEscape,
  placeTwilioCall,
  getTwilioMessageStatus,
  mapTwilioMessageStatus,
  mapMetaDeliveryStatus,
};
