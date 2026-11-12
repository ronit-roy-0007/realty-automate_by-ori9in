'use strict';

const assert = require('node:assert/strict');
const {
  sanitizeCustomerFacts,
  mergeCustomerFacts,
  shouldHandoffQualification,
  persistCustomerFacts,
} = require('../services/customerFacts');

const valid = sanitizeCustomerFacts({
  buying_intent: 'buy',
  budget_min: 300000,
  budget_max: 450000,
  preferred_location: 'Austin',
  property_type: 'condo',
  bedrooms: 2,
  bathrooms: 2,
  purchase_timeline: '3_to_6_months',
  lead_temperature: 'HOT',
  intent_score: 99,
});
assert.equal(valid.buying_intent, 'buy');
assert.equal(valid.lead_intent, 'BUY');
assert.equal(valid.budget_min, 300000);
assert.equal(valid.preferred_location, 'Austin');
assert.equal(valid.property_type, 'condo');

assert.equal(valid.purchase_timeline, '3_to_6_months');
const extended = sanitizeCustomerFacts({
  financial_readiness: 'preapproved', decision_readiness: 'ready_for_viewing',
  expected_selling_price: 425000, property_condition: 'good', ownership_readiness: 'ready_to_list',
  expected_rent: 2200, availability_date: '2026-12-01', lease_duration: '12_months',
  move_in_date: '2027-01-01', investment_strategy: 'buy_and_hold',
  investment_horizon: '5_years', investment_objectives: 'cash_flow',
  additional_requirements: { parking: true, pets: 'allowed' },
});
assert.equal(extended.financial_readiness, 'preapproved');
assert.equal(extended.expected_selling_price, 425000);
assert.equal(extended.availability_date, '2026-12-01');
assert.deepEqual(extended.requirements, { parking: true, pets: 'allowed' });
const extendedMerge = mergeCustomerFacts({ requirements: { garage: true } }, { requirements: { parking: true } });
assert.deepEqual(extendedMerge.requirements, { garage: true, parking: true });
assert.equal(valid.lead_temperature, undefined);
assert.equal(valid.intent_score, undefined);

const missing = sanitizeCustomerFacts({ buying_intent: null, budget_min: '', preferred_location: 'unknown' });
assert.equal(Object.keys(missing).length, 0);

const malformed = sanitizeCustomerFacts({
  buying_intent: 'not-an-intent',
  budget_min: 'abc',
  budget_max: -5,
  bedrooms: 'plenty',
  bathrooms: {},
  purchase_timeline: 'soon-ish',
  property_type: '<script>alert(1)</script>',
});
assert.equal(malformed.buying_intent, undefined);
assert.equal(malformed.budget_min, undefined);
assert.equal(malformed.budget_max, undefined);
assert.equal(malformed.bedrooms, undefined);
assert.equal(malformed.bathrooms, undefined);
assert.equal(malformed.purchase_timeline, undefined);
assert.equal(malformed.property_type, undefined);

const conflicting = sanitizeCustomerFacts({ budget_min: 500000, budget_max: 200000 });
assert.equal(conflicting.budget_min, undefined);
assert.equal(conflicting.budget_max, undefined);

const merged = mergeCustomerFacts(
  { buying_intent: 'buy', budget_min: 300000, preferred_location: 'Dallas' },
  { buying_intent: null, budget_min: '', preferred_location: 'Austin', bedrooms: 3 },
);
assert.equal(merged.buying_intent, 'buy');
assert.equal(merged.budget_min, 300000);
assert.equal(merged.preferred_location, 'Austin');
assert.equal(merged.bedrooms, 3);

const thin = shouldHandoffQualification({ lead_intent: 'BUY', preferred_location: 'Dallas' }, { qualification_status: 'pending' });
assert.equal(thin, false);

const enough = shouldHandoffQualification({
  lead_intent: 'BUY',
  preferred_location: 'Austin',
  property_type: 'condo',
  budget_min: 300000,
  bedrooms: 2,
}, { qualification_status: 'pending' });
assert.equal(enough, true);

const alreadyDone = shouldHandoffQualification({
  lead_intent: 'BUY',
  preferred_location: 'Austin',
  property_type: 'condo',
  budget_min: 300000,
}, { qualification_status: 'completed' });
assert.equal(alreadyDone, false);

const duringTakeover = shouldHandoffQualification({
  lead_intent: 'BUY',
  preferred_location: 'Austin',
  property_type: 'condo',
  budget_min: 300000,
}, { qualification_status: 'pending' }, { escalate: true });
assert.equal(duringTakeover, false);

async function main() {
  const calls = [];
  const fakeClient = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/SELECT id, tenant_id/.test(sql)) {
        return { rows: [{ id: params[1], tenant_id: params[0], buying_intent: 'buy', budget_min: 250000, qualification_status: 'pending' }] };
      }
      return { rows: [{ id: params[1], buying_intent: params[2], budget_min: params[4] || 250000 }] };
    },
  };
  const row = await persistCustomerFacts(fakeClient, 'tenant-a', 'lead-a', { buying_intent: null, budget_min: '', preferred_location: 'Austin' });
  assert.ok(row);
  const update = calls.find((c) => /UPDATE leads/.test(c.sql));
  assert.equal(update.params[0], 'tenant-a');
  assert.equal(update.params[1], 'lead-a');
  assert.equal(update.params[2], null);
  assert.equal(update.params[4], null);
  assert.equal(update.params[6], 'Austin');
  const extendedCalls = [];
  const extendedClient = {
    async query(sql, params) {
      extendedCalls.push({ sql, params });
      if (/SELECT id, tenant_id/.test(sql)) return { rows: [{ id: 'lead-b', tenant_id: 'tenant-a' }] };
      return { rows: [{ id: 'lead-b' }] };
    },
  };
  await persistCustomerFacts(extendedClient, 'tenant-a', 'lead-b', {
    financial_readiness: 'preapproved', expected_selling_price: 425000,
    availability_date: '2026-12-01', additional_requirements: { parking: true },
  });
  const extendedUpdate = extendedCalls.find((c) => /UPDATE leads/.test(c.sql));
  assert.match(extendedUpdate.sql, /financial_readiness = COALESCE/);
  assert.match(extendedUpdate.sql, /requirements = COALESCE/);
  assert.equal(extendedUpdate.params[11], 'preapproved');
  assert.equal(extendedUpdate.params[14], 425000);
  assert.equal(extendedUpdate.params[18], '2026-12-01');
  assert.equal(extendedUpdate.params[24], JSON.stringify({ parking: true }));
  console.log('Customer fact persistence unit tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
