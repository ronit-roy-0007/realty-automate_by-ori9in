'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const schemas = {
  website: JSON.parse(fs.readFileSync(path.join(ROOT, 'schemas/website_webhook.json'))),
  voice: JSON.parse(fs.readFileSync(path.join(ROOT, 'schemas/voice_webhook.json'))),
  messaging: JSON.parse(fs.readFileSync(path.join(ROOT, 'schemas/messaging_webhook.json'))),
};

function required(schema, value) {
  for (const field of schema.required || []) assert.ok(Object.prototype.hasOwnProperty.call(value, field), `${field} is required`);
}

const website = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/website_lead_payload.json')));
required(schemas.website, website);
assert.ok(website.email || website.phone, 'website lead needs a contact method');
assert.equal(Object.prototype.hasOwnProperty.call(website, 'tenant_id'), false, 'public payload must not choose tenant');
assert.ok(website.budget_max >= website.budget_min);

const voice = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/voice_call_payload.json')));
required(schemas.voice, voice);
required(schemas.voice.properties.call, voice.call);
assert.equal(voice.provider, 'retell');

const message = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/whatsapp_message_payload.json')));
required(schemas.messaging, message);
required(schemas.messaging.properties.message, message.message);
assert.equal(message.message.channel, 'whatsapp');

const optOut = { ...message, event_type: 'opt_out', message: { ...message.message, body: 'STOP' } };
assert.match(optOut.message.body.toUpperCase(), /\bSTOP\b/);

console.log('Webhook contract tests passed:', { website: website.intent, voice: voice.event_type, message: message.event_type, optOut: optOut.event_type });
