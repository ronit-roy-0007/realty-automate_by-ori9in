'use strict';

const assert = require('node:assert/strict');
const { calculateLeadScore, normalizeIntent } = require('./lead_scoring');

assert.equal(normalizeIntent('sell'), 'SELL');
assert.equal(normalizeIntent('landlord'), 'RENT_OUT');
assert.equal(normalizeIntent('1031'), 'UNKNOWN');
assert.equal(normalizeIntent('invest'), 'INVEST');

const hotBuy = calculateLeadScore({
  lead_intent: 'BUY',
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
assert.equal(hotBuy.lead_intent, 'BUY');
assert.equal(hotBuy.lead_temperature, 'HOT');
assert.equal(hotBuy.intent_category, 'HOT');
assert.equal(hotBuy.intent_score, 100);
assert.equal(hotBuy.lead_score, 100);
assert.equal(hotBuy.classification_provisional, false);

const hotSell = calculateLeadScore({
  lead_intent: 'SELL',
  preferred_location: 'Dallas',
  property_type: 'single_family',
  bedrooms: 4,
  estimated_value: 520000,
  expected_selling_price: 535000,
  property_condition: 'good',
  timeline: 'within_30_days',
  ownership_readiness: 'ready_to_list',
  confidence: 0.9,
  unknown_fields: [],
});
assert.equal(hotSell.lead_intent, 'SELL');
assert.equal(hotSell.lead_temperature, 'HOT');
assert.ok(hotSell.intent_score >= 75);

const hotRent = calculateLeadScore({
  lead_intent: 'RENT',
  preferred_location: 'Plano',
  budget_min: 1800,
  budget_max: 2200,
  property_type: 'condo',
  bedrooms: 2,
  move_in_date: '2026-12-01',
  lease_duration: '12_months',
  confidence: 0.88,
  unknown_fields: [],
});
assert.equal(hotRent.lead_intent, 'RENT');
assert.equal(hotRent.lead_temperature, 'HOT');

const landlord = calculateLeadScore({
  lead_intent: 'RENT_OUT',
  preferred_location: 'Dallas',
  property_type: 'single_family',
  bedrooms: 3,
  expected_rent: 2400,
  availability_date: '2026-12-15',
  property_condition: 'excellent',
  confidence: 0.9,
  unknown_fields: [],
});
assert.equal(landlord.lead_intent, 'RENT_OUT');
assert.equal(landlord.lead_temperature, 'HOT');

const investor = calculateLeadScore({
  lead_intent: 'INVEST',
  budget_min: 250000,
  budget_max: 400000,
  preferred_location: 'Austin',
  investment_strategy: 'buy_and_hold',
  investment_horizon: '5_years',
  investment_objectives: 'cash_flow',
  confidence: 0.9,
  unknown_fields: [],
});
assert.equal(investor.lead_intent, 'INVEST');
assert.equal(investor.lead_temperature, 'HOT');

const medium = calculateLeadScore({
  buying_intent: 'buy',
  timeline: '3_to_6_months',
  budget_min: 300000,
  budget_max: 300000,
  preferred_location: 'Austin',
  property_type: 'condo',
  confidence: 0.85,
  unknown_fields: ['financial_readiness', 'decision_readiness'],
});
assert.equal(medium.lead_intent, 'BUY');
assert.equal(medium.lead_temperature, 'MEDIUM');
assert.equal(medium.intent_category, 'MEDIUM');
assert.equal(medium.classification_provisional, true);

const pending = calculateLeadScore({
  buying_intent: 'general_inquiry',
  timeline: 'undecided',
  confidence: 0.8,
  unknown_fields: ['budget', 'requirements', 'financial_readiness', 'decision_readiness'],
});
assert.equal(pending.lead_intent, 'UNKNOWN');
assert.equal(pending.lead_temperature, 'PENDING');

const empty = calculateLeadScore({});
assert.equal(empty.lead_intent, 'UNKNOWN');
assert.equal(empty.lead_temperature, 'PENDING');

const failed = calculateLeadScore({ qualification_failed: true, buying_intent: 'buy', lead_intent: 'BUY' });
assert.equal(failed.lead_temperature, 'PENDING');

const cold = calculateLeadScore({
  lead_intent: 'BUY',
  buying_intent: 'buy',
  timeline: 'over_12_months',
  budget_min: 50000,
  budget_max: 40000,
  financial_readiness: 'planning_financing',
  decision_readiness: 'researching',
  confidence: 0.8,
  unknown_fields: [],
});
assert.ok(['COLD', 'MEDIUM'].includes(cold.lead_temperature));
assert.ok(cold.intent_score < 75);

const laterHot = calculateLeadScore({
  buying_intent: 'buy',
  timeline: 'within_30_days',
  budget_min: 300000,
  budget_max: 350000,
  preferred_location: 'Austin',
  property_type: 'single_family',
  bedrooms: 3,
  bathrooms: 2,
  financial_readiness: 'preapproved',
  decision_readiness: 'ready_for_consultation',
  confidence: 0.9,
  unknown_fields: [],
});
assert.equal(laterHot.lead_temperature, 'HOT');

const withOneContact = calculateLeadScore({ ...medium, message_count: 1 });
const withManyContacts = calculateLeadScore({ ...medium, message_count: 100, call_count: 50, followup_attempts: 20 });
assert.deepEqual(withOneContact, withManyContacts);

assert.notEqual(hotSell.lead_intent, hotSell.lead_temperature);

console.log('Lead scoring tests passed:', {
  hotBuy: hotBuy.intent_score,
  hotSell: hotSell.intent_score,
  hotRent: hotRent.intent_score,
  landlord: landlord.intent_score,
  investor: investor.intent_score,
  medium: medium.intent_score,
  pending: pending.intent_score,
  cold: cold.intent_score,
});
