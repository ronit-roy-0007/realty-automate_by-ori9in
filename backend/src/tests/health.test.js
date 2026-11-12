'use strict';

const assert = require('node:assert/strict');
const {
  STATUS,
  fromPresence,
  entry,
  checkGemini,
  checkTwilio,
  checkMetaWhatsApp,
  checkDeepgram,
  checkElevenLabs,
  checkGoogleCalendar,
  checkResend,
  checkN8n,
} = require('../services/health');

assert.equal(STATUS.NOT_CONFIGURED, 'not_configured');
assert.equal(STATUS.CONFIGURED, 'configured');
assert.equal(STATUS.AUTH_VERIFIED, 'authentication_verified');
assert.equal(STATUS.OPERATIONAL, 'operational');
assert.equal(STATUS.TEMPORARILY_UNAVAILABLE, 'temporarily_unavailable');
assert.equal(STATUS.FAILED, 'failed');

const missing = fromPresence(false, 'Twilio');
assert.equal(missing.status, STATUS.NOT_CONFIGURED);
assert.equal(missing.configured, false);

const present = fromPresence(true, 'Twilio');
assert.equal(present.status, STATUS.CONFIGURED);
assert.equal(present.configured, true);
assert.match(present.message, /not verified/);
assert.notEqual(present.status, STATUS.AUTH_VERIFIED);
assert.notEqual(present.status, STATUS.OPERATIONAL);

const live = entry({ status: STATUS.OPERATIONAL, configured: true, message: 'PostgreSQL accepted a connection' });
assert.equal(live.status, STATUS.OPERATIONAL);
assert.equal(live.configured, true);

async function run() {
  const geminiPresence = await checkGemini({ apiKey: 'stored-key', probe: false });
  assert.equal(geminiPresence.status, STATUS.CONFIGURED);
  assert.notEqual(geminiPresence.status, STATUS.AUTH_VERIFIED);

  const geminiMissing = await checkGemini({ apiKey: '', probe: true });
  assert.equal(geminiMissing.status, STATUS.NOT_CONFIGURED);

  const twilioIncomplete = await checkTwilio({ credentials: { account_sid: 'ACxxxx' }, probe: true });
  assert.equal(twilioIncomplete.status, STATUS.CONFIGURED);
  assert.match(twilioIncomplete.message, /incomplete/i);

  const twilioMissing = await checkTwilio({ credentials: {}, probe: true });
  assert.equal(twilioMissing.status, STATUS.NOT_CONFIGURED);

  const metaIncomplete = await checkMetaWhatsApp({ credentials: { access_token: 'token' }, probe: true });
  assert.equal(metaIncomplete.status, STATUS.CONFIGURED);

  const deepgramPresence = await checkDeepgram({ credentials: { api_key: 'dg-key' }, probe: false });
  assert.equal(deepgramPresence.status, STATUS.CONFIGURED);
  assert.notEqual(deepgramPresence.status, STATUS.OPERATIONAL);

  const elevenPresence = await checkElevenLabs({ credentials: { api_key: 'el-key' }, probe: false });
  assert.equal(elevenPresence.status, STATUS.CONFIGURED);

  const calendarIncomplete = await checkGoogleCalendar({
    credentials: { client_id: 'id', calendar_id: 'primary' },
    probe: true,
  });
  assert.equal(calendarIncomplete.status, STATUS.CONFIGURED);
  assert.match(calendarIncomplete.message, /incomplete/i);

  const calendarMissing = await checkGoogleCalendar({ credentials: {}, probe: false });
  assert.equal(calendarMissing.status, STATUS.NOT_CONFIGURED);

  const prevResend = process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_KEY;
  const resendMissing = await checkResend({ probe: false });
  assert.equal(resendMissing.status, STATUS.NOT_CONFIGURED);
  process.env.RESEND_API_KEY = 're_test';
  const resendPresent = await checkResend({ probe: false });
  assert.equal(resendPresent.status, STATUS.CONFIGURED);
  if (prevResend === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = prevResend;

  const prevN8n = process.env.N8N_EDITOR_BASE_URL;
  process.env.N8N_EDITOR_BASE_URL = 'http://127.0.0.1:5678';
  const n8n = checkN8n();
  assert.equal(n8n.status, STATUS.CONFIGURED);
  assert.notEqual(n8n.status, STATUS.OPERATIONAL);
  if (prevN8n === undefined) delete process.env.N8N_EDITOR_BASE_URL;
  else process.env.N8N_EDITOR_BASE_URL = prevN8n;

  console.log('Provider health unit tests passed');
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
