'use strict';

const assert = require('node:assert/strict');
const { normalizePhone, normalizeEmail } = require('../services/identity');
const { followupCopy, inQuietHours } = require('../services/followupWorker');
const { normalizeIntent } = require('../scoring');

assert.equal(normalizePhone('+1 (214) 555-0199'), '+12145550199');
assert.equal(normalizePhone('whatsapp:+12145550100'), '+12145550100');
assert.equal(normalizePhone(''), null);
assert.equal(normalizeEmail('Owner@Demo.Local'), 'owner@demo.local');
assert.equal(normalizeEmail('not-an-email'), null);

assert.equal(normalizeIntent('landlord'), 'RENT_OUT');
assert.equal(normalizeIntent('1031'), 'UNKNOWN');
assert.equal(normalizeIntent('BUY'), 'BUY');

const buyCopy = followupCopy({ lead_intent: 'BUY', preferred_location: 'Dallas' }, { full_name: 'Alex Rivera' });
assert.match(buyCopy, /STOP/);
assert.match(buyCopy, /Alex|Dallas/i);

const unknownCopy = followupCopy({ lead_intent: 'UNKNOWN' }, {});
assert.match(unknownCopy, /buy, sell, rent, or invest/i);

assert.equal(inQuietHours(new Date('2026-06-01T03:00:00Z'), 'UTC'), true);
assert.equal(inQuietHours(new Date('2026-06-01T15:00:00Z'), 'UTC'), false);

console.log('Identity and follow-up unit tests passed');
