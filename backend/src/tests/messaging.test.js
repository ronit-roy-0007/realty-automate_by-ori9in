'use strict';

const assert = require('node:assert/strict');
const { twilioSignature, verifyTwilioSignature, twilioRequestUrl, verifyMetaSignature, mapTwilioMessageStatus, mapMetaDeliveryStatus, twimlGather } = require('../services/messaging');

const authToken = 'test-token';
const url = 'https://example.invalid/webhooks/messaging';
const params = { Body: 'hello', From: '+12145550100', To: '+12145550999' };
const signature = twilioSignature({ authToken, url, params });
assert.equal(verifyTwilioSignature({ authToken, url, params, signature }), true);
assert.equal(verifyTwilioSignature({ authToken, url, params, signature: 'nope' }), false);

const payload = '{"object":"whatsapp_business_account"}';
const appSecret = 'meta-secret';
const crypto = require('node:crypto');
const metaSig = 'sha256=' + crypto.createHmac('sha256', appSecret).update(payload).digest('hex');
assert.equal(verifyMetaSignature({ appSecret, payload, signature: metaSig }), true);
assert.equal(verifyMetaSignature({ appSecret, payload, signature: 'sha256=00' }), false);

assert.equal(mapTwilioMessageStatus('queued'), 'queued');
assert.equal(mapTwilioMessageStatus('accepted'), 'queued');
assert.equal(mapTwilioMessageStatus('sent'), 'sent');
assert.equal(mapTwilioMessageStatus('delivered'), 'sent');
assert.equal(mapTwilioMessageStatus('failed'), 'failed');
assert.notEqual(mapTwilioMessageStatus('queued'), 'sent');
assert.equal(mapMetaDeliveryStatus('sent'), 'sent');
assert.equal(mapMetaDeliveryStatus('delivered'), 'delivered');
assert.equal(mapMetaDeliveryStatus('read'), 'read');
assert.equal(mapMetaDeliveryStatus('failed'), 'failed');
assert.equal(mapMetaDeliveryStatus('deleted'), 'undeliverable');
assert.match(twimlGather({ prompt: 'Hello', action: '/webhooks/voice/twilio/gather' }), /<Gather/);

const reqUrl = twilioRequestUrl({
  headers: { 'x-forwarded-proto': 'https', host: 'crm.example.invalid' },
  protocol: 'http',
  originalUrl: '/webhooks/voice/twilio?tenant=abc',
  get(name) { return name.toLowerCase() === 'host' ? 'crm.example.invalid' : undefined; },
});
assert.equal(reqUrl, 'https://crm.example.invalid/webhooks/voice/twilio?tenant=abc');

console.log('Messaging signature tests passed');
