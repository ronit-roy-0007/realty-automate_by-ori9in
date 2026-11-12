'use strict';

const assert = require('node:assert/strict');
const { calculateLeadScore } = require('../../../scripts/lead_scoring');
const { scoreLead, mergeFacts, normalizeIntent } = require('../scoring');
const gemini = require('../services/gemini');
const { followupCopy, inQuietHours } = require('../services/followupWorker');

assert.equal(typeof gemini.generateJson, 'function');
assert.equal(typeof gemini.parseModelJson, 'function');
assert.deepEqual(gemini.parseModelJson('{"ok":true}'), { ok: true });

assert.equal(normalizeIntent('I want to sell'), 'UNKNOWN');
assert.equal(normalizeIntent('sell'), 'SELL');

const empty = scoreLead({}, { qualificationFailed: true });
assert.equal(empty.lead_temperature, 'PENDING');
assert.equal(empty.intent_category, 'PENDING');

const merged = mergeFacts({ buying_intent: 'buy', lead_intent: 'BUY' }, { buying_intent: null, preferred_location: 'Dallas' });
assert.equal(merged.buying_intent, 'buy');
assert.equal(merged.preferred_location, 'Dallas');
assert.equal(merged.lead_intent, 'BUY');

const blockedScore = mergeFacts(
  { buying_intent: 'buy', lead_intent: 'BUY', preferred_location: 'Austin' },
  { lead_temperature: 'HOT', intent_score: 99, intent_category: 'HOT', score: 88, raw_score: 77 },
);
assert.equal(blockedScore.lead_temperature, undefined);
assert.equal(blockedScore.intent_score, undefined);
assert.equal(blockedScore.intent_category, undefined);
assert.equal(blockedScore.score, undefined);
assert.equal(blockedScore.preferred_location, 'Austin');

const pendingThin = calculateLeadScore({ buying_intent: 'general_inquiry' });
assert.equal(pendingThin.lead_temperature, 'PENDING');
assert.equal(pendingThin.lead_intent, 'UNKNOWN');

const scored = calculateLeadScore({
  buying_intent: 'buy',
  timeline: 'within_30_days',
  budget_min: 400000,
  budget_max: 450000,
  preferred_location: 'Dallas',
  property_type: 'single_family',
  bedrooms: 3,
  bathrooms: 2,
  financial_readiness: 'preapproved',
  decision_readiness: 'ready_for_viewing',
  confidence: 0.92,
  unknown_fields: [],
});
assert.equal(scored.lead_intent, 'BUY');
assert.equal(scored.lead_temperature, 'HOT');

const sell = calculateLeadScore({
  lead_intent: 'SELL',
  preferred_location: 'Dallas',
  property_type: 'single_family',
  bedrooms: 3,
  estimated_value: 400000,
  expected_selling_price: 425000,
  property_condition: 'good',
  timeline: 'within_30_days',
  ownership_readiness: 'ready_to_list',
  confidence: 0.9,
});
assert.equal(sell.lead_intent, 'SELL');
assert.notEqual(sell.lead_intent, sell.lead_temperature);

const copy = followupCopy({ lead_intent: 'SELL', preferred_location: 'Dallas' }, { full_name: 'Jordan Miles' });
assert.match(copy, /STOP/);
assert.match(copy, /Jordan|valuation/i);

const quiet = inQuietHours(new Date('2026-01-01T03:00:00Z'), 'UTC');
assert.equal(quiet, true);

console.log('Backend scoring unit tests passed');
