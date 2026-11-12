'use strict';

const assert = require('node:assert/strict');
const { calculateLeadScore } = require('../../../scripts/lead_scoring');
const { nextMissingQuestion, factsFromLead } = require('../services/conversation');

const intents = ['BUY', 'SELL', 'RENT', 'RENT_OUT', 'INVEST'];
for (const intent of intents) {
  const thin = calculateLeadScore({ lead_intent: intent });
  assert.equal(thin.lead_intent, intent);
  assert.equal(thin.lead_temperature, 'PENDING');
}

const buyQ = nextMissingQuestion('BUY', { lead_intent: 'BUY' }, []);
assert.equal(buyQ.field, 'budget');

const sellFacts = factsFromLead({ lead_intent: 'SELL', preferred_location: 'Dallas', property_type: 'single_family', bedrooms: 3 });
const sellQ = nextMissingQuestion('SELL', sellFacts, []);
assert.equal(sellQ.field, 'estimated_value');

const rentQ = nextMissingQuestion('RENT', { preferred_location: 'Plano', budget_min: 2000 }, []);
assert.ok(['property_type', 'bedrooms', 'move_in_date', 'lease_duration'].includes(rentQ.field));

console.log('Intent conversation unit tests passed');
