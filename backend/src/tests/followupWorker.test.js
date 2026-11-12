'use strict';

const assert = require('node:assert/strict');
const {
  followupCopy,
  deliveryChannel,
  inQuietHours,
  backoffHours,
  mapDeliveryStatus,
  STATUS,
  MAX_ATTEMPTS,
} = require('../services/followupWorker');

assert.equal(STATUS.QUEUED, 'queued');
assert.equal(STATUS.SENT, 'sent');
assert.notEqual(STATUS.QUEUED, STATUS.SENT);
assert.equal(mapDeliveryStatus({ status: 'queued' }), STATUS.QUEUED);
assert.equal(mapDeliveryStatus({ status: 'sent' }), STATUS.SENT);
assert.notEqual(mapDeliveryStatus({ status: 'queued' }), mapDeliveryStatus({ status: 'sent' }));
assert.equal(mapDeliveryStatus({ status: 'skipped' }), STATUS.SKIPPED);
assert.equal(mapDeliveryStatus({ status: 'failed' }), STATUS.FAILED);
assert.equal(mapDeliveryStatus(null), STATUS.FAILED);
assert.equal(mapDeliveryStatus({ status: 'queued' }) === STATUS.SENT, false);
assert.ok(Object.values(STATUS).includes('queued'));
assert.ok(Object.values(STATUS).includes('sent'));

assert.equal(backoffHours(1), 1);
assert.equal(backoffHours(2), 2);
assert.equal(backoffHours(3), 4);
assert.equal(backoffHours(4), 8);
assert.equal(backoffHours(5), 16);
assert.equal(backoffHours(8), 24);
assert.ok(MAX_ATTEMPTS >= 5);

assert.equal(inQuietHours(new Date('2026-01-01T03:00:00Z'), 'UTC'), true);
assert.equal(inQuietHours(new Date('2026-01-01T15:00:00Z'), 'UTC'), false);

assert.equal(deliveryChannel('voice'), 'sms');
assert.equal(deliveryChannel('website'), 'email');
assert.equal(deliveryChannel('whatsapp'), 'whatsapp');

const copy = followupCopy({ lead_intent: 'RENT', preferred_location: 'Plano' }, { full_name: 'Casey Lee' });
assert.match(copy, /STOP/);
assert.match(copy, /Casey|Plano|rental/i);

console.log('Follow-up worker unit tests passed');
