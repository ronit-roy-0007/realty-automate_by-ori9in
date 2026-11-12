'use strict';

const assert = require('node:assert/strict');
const {
  purposeAllowed,
  hasVoiceConsent,
  hasMarketingConsent,
  inboundDoesNotGrantMarketing,
  withinCallingHours,
  nextCallingWindow,
  assertCanPlaceOutbound,
  ALLOWED_PURPOSES,
} = require('../services/voice/tcpa');

assert.equal(purposeAllowed('requested_callback'), true);
assert.equal(purposeAllowed('marketing_blast'), false);
assert.equal(ALLOWED_PURPOSES.includes('qualified_follow_up'), true);

assert.equal(hasVoiceConsent({ consent_state: { voice: true } }, 'qualified_follow_up'), true);
assert.equal(hasVoiceConsent({ consent_state: { opted_out_at: '2026-01-01' } }, 'requested_callback'), false);
assert.equal(hasVoiceConsent({ consent_state: { dnc: true } }, 'requested_callback'), false);
assert.equal(hasVoiceConsent({ consent_state: { callback_requested_at: '2026-01-01' } }, 'requested_callback'), true);
assert.equal(hasVoiceConsent({ consent_state: {} }, 'qualified_follow_up'), false);
assert.equal(hasVoiceConsent({ consent_state: { inbound_inquiry: true, inbound_call_at: '2026-01-01' } }, 'qualified_follow_up'), false);
assert.equal(hasMarketingConsent({ consent_state: { inbound_inquiry: true, inbound_call_at: '2026-01-01' } }), false);
assert.equal(inboundDoesNotGrantMarketing({ inbound_inquiry: true, inbound_call_at: '2026-01-01' }), true);
assert.equal(hasVoiceConsent({ consent_state: { inbound_call_at: '2026-01-01' } }, 'missed_call_callback'), true);

assert.equal(withinCallingHours(new Date('2026-01-01T15:00:00Z'), 'UTC'), true);
assert.equal(withinCallingHours(new Date('2026-01-01T03:00:00Z'), 'UTC'), false);
assert.ok(nextCallingWindow(new Date('2026-01-01T03:00:00Z'), 'UTC') > new Date('2026-01-01T03:00:00Z'));

assert.doesNotThrow(() => assertCanPlaceOutbound({
  customer: { consent_state: { voice: true } },
  purpose: 'requested_callback',
  timezone: 'UTC',
  now: new Date('2026-01-01T15:00:00Z'),
}));

let hoursErr = null;
try {
  assertCanPlaceOutbound({
    customer: { consent_state: { voice: true } },
    purpose: 'requested_callback',
    timezone: 'UTC',
    now: new Date('2026-01-01T03:00:00Z'),
  });
} catch (error) { hoursErr = error; }
assert.equal(hoursErr.code, 'TCPA_HOURS');
assert.ok(hoursErr.retryAt);

let consentErr = null;
try {
  assertCanPlaceOutbound({
    customer: { consent_state: {} },
    purpose: 'qualified_follow_up',
    timezone: 'UTC',
    now: new Date('2026-01-01T15:00:00Z'),
  });
} catch (error) { consentErr = error; }
assert.equal(consentErr.code, 'TCPA_CONSENT');

let purposeErr = null;
try {
  assertCanPlaceOutbound({
    customer: { consent_state: { voice: true } },
    purpose: 'cold_marketing',
    timezone: 'UTC',
    now: new Date('2026-01-01T15:00:00Z'),
  });
} catch (error) { purposeErr = error; }
assert.equal(purposeErr.code, 'TCPA_PURPOSE');

let dncErr = null;
try {
  assertCanPlaceOutbound({
    customer: { consent_state: { voice: true } },
    purpose: 'requested_callback',
    timezone: 'UTC',
    now: new Date('2026-01-01T15:00:00Z'),
    onDnc: true,
  });
} catch (error) { dncErr = error; }
assert.equal(dncErr.code, 'TCPA_DNC');

let retryErr = null;
try {
  assertCanPlaceOutbound({
    customer: { consent_state: { voice: true } },
    purpose: 'requested_callback',
    timezone: 'UTC',
    now: new Date('2026-01-01T15:00:00Z'),
    attemptCount: 3,
    maxAttempts: 3,
  });
} catch (error) { retryErr = error; }
assert.equal(retryErr.code, 'TCPA_RETRY_LIMIT');

console.log('TCPA outbound policy unit tests passed');
