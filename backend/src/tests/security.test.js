'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { followupDeliveryChannel } = require('../services/qualification');
const { deliveryChannel } = require('../services/followupWorker');
const { twilioSignature, verifyTwilioSignature, twilioRequestUrl } = require('../services/messaging');
const { streamUpgradeAllowed } = require('../services/voice/stream');

assert.equal(followupDeliveryChannel('voice'), 'sms');
assert.equal(followupDeliveryChannel('website'), 'email');
assert.equal(followupDeliveryChannel('whatsapp'), 'whatsapp');
assert.equal(followupDeliveryChannel('sms'), 'sms');
assert.equal(followupDeliveryChannel('email'), 'email');
assert.equal(followupDeliveryChannel('unknown'), 'sms');
assert.equal(deliveryChannel('voice'), 'sms');
assert.equal(deliveryChannel('website'), 'email');
assert.notEqual(followupDeliveryChannel('voice'), 'voice');

const root = path.join(__dirname, '../../..');
const rls003 = fs.readFileSync(path.join(root, 'database/003_rls_policies.sql'), 'utf8');
const rls013 = fs.readFileSync(path.join(root, 'database/013_rls_backend_role.sql'), 'utf8');
const rls014 = fs.readFileSync(path.join(root, 'database/014_rls_require_tenant_context.sql'), 'utf8');
const rls015 = fs.readFileSync(path.join(root, 'database/015_tenant_reference_guards.sql'), 'utf8');
const migrateSrc = fs.readFileSync(path.join(__dirname, '../migrate.js'), 'utf8');
const webhooksSrc = fs.readFileSync(path.join(__dirname, '../routes/webhooks.js'), 'utf8');
const dbSrc = fs.readFileSync(path.join(__dirname, '../db.js'), 'utf8');
const dashboardSrc = fs.readFileSync(path.join(__dirname, '../routes/dashboard.js'), 'utf8');
const followupSrc = fs.readFileSync(path.join(__dirname, '../services/followupWorker.js'), 'utf8');

assert.match(rls003, /CREATE OR REPLACE FUNCTION app\.is_backend_role\(\)/);
assert.match(rls003, /'aether'/);
assert.match(rls003, /app\.is_backend_role\(\)/);
assert.match(rls003, /app\.current_tenant_id\(\) IS NULL THEN/);
assert.doesNotMatch(rls003, /session_user IN \('n8n_app', 'postgres'\) THEN/);
assert.match(rls013, /voice_sessions/);
assert.match(rls013, /outbound_call_jobs/);
assert.match(rls013, /'aether'/);
assert.match(rls014, /app\.current_tenant_id\(\) IS NULL THEN/);
assert.match(rls014, /backend_queue_scan ON followup_sequences/);
assert.match(rls014, /backend_queue_scan ON outbound_call_jobs/);
assert.match(migrateSrc, /013_rls_backend_role\.sql/);
assert.match(migrateSrc, /014_rls_require_tenant_context\.sql/);
assert.match(migrateSrc, /015_tenant_reference_guards\.sql/);
assert.match(rls015, /assigned_agent_id/);
assert.match(rls015, /listing_agent_id/);
assert.match(rls015, /property_id/);
assert.match(rls015, /call_record_id/);
assert.match(rls015, /voice_sessions/);
assert.match(rls015, /outbound_call_jobs/);
assert.match(rls015, /CREATE TRIGGER assert_same_tenant_%I/);
assert.match(dashboardSrc, /\/integrations\/health/);
assert.match(followupSrc, /FROM followup_sequences fs\s+WHERE fs\.sequence_status='active'/);

assert.match(webhooksSrc, /function rejectUnsignedTwilio/);
assert.match(webhooksSrc, /if \(rejectUnsignedTwilio\(req, res/);
assert.match(webhooksSrc, /router\.all\('\/voice\/twilio'/);
assert.match(webhooksSrc, /router\.post\('\/voice\/twilio\/gather'/);
assert.match(webhooksSrc, /router\.post\('\/voice\/twilio\/status'/);
assert.match(webhooksSrc, /Unauthorized: invalid or missing API key/);
assert.match(webhooksSrc, /NODE_ENV \|\| ''\)\.toLowerCase\(\) === 'production'\) return null/);
assert.match(dbSrc, /set_config\('app\.tenant_id'/);
assert.match(dashboardSrc, /function tenant\(req\)/);
assert.match(dashboardSrc, /requireAuth/);

(async () => {
  const prevRequire = process.env.REQUIRE_WEBHOOK_SIGNATURES;
  const prevDemo = process.env.DEMO_MODE;
  const prevToken = process.env.TWILIO_AUTH_TOKEN;
  process.env.REQUIRE_WEBHOOK_SIGNATURES = 'true';
  process.env.DEMO_MODE = 'false';
  process.env.TWILIO_AUTH_TOKEN = 'test-token';

  const unsignedReq = {
    headers: { 'x-forwarded-proto': 'https', host: 'crm.example.invalid' },
    protocol: 'https',
    originalUrl: '/webhooks/voice/stream',
    url: '/webhooks/voice/stream',
    get(name) { return this.headers[String(name).toLowerCase()] || this.headers.host; },
  };
  assert.equal(await streamUpgradeAllowed(unsignedReq), false);

  const signedReq = {
    ...unsignedReq,
    headers: { ...unsignedReq.headers },
    get(name) { return this.headers[String(name).toLowerCase()] || this.headers.host; },
  };
  const streamUrl = twilioRequestUrl(signedReq);
  assert.equal(streamUrl, 'https://crm.example.invalid/webhooks/voice/stream');
  signedReq.headers['x-twilio-signature'] = twilioSignature({ authToken: 'test-token', url: streamUrl, params: {} });
  assert.equal(await streamUpgradeAllowed(signedReq), true);
  assert.equal(verifyTwilioSignature({
    authToken: 'test-token',
    url: streamUrl,
    params: {},
    signature: signedReq.headers['x-twilio-signature'],
  }), true);

  if (prevRequire === undefined) delete process.env.REQUIRE_WEBHOOK_SIGNATURES;
  else process.env.REQUIRE_WEBHOOK_SIGNATURES = prevRequire;
  if (prevDemo === undefined) delete process.env.DEMO_MODE;
  else process.env.DEMO_MODE = prevDemo;
  if (prevToken === undefined) delete process.env.TWILIO_AUTH_TOKEN;
  else process.env.TWILIO_AUTH_TOKEN = prevToken;

  console.log('Security and tenant-isolation unit tests passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
