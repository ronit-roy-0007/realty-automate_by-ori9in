'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
require('../env');
const testDbUrl = process.env.AETHER_TEST_DATABASE_URL;
if (!testDbUrl) throw new Error('Safety stop: set AETHER_TEST_DATABASE_URL to a dedicated disposable test database before running this integration suite.');
const testDbName = new URL(testDbUrl).pathname.replace(/^\//, '');
if (!/test/i.test(testDbName)) throw new Error('Safety stop: test database name must contain the word test.');
const { withTenant, query } = require('../db');
const { recommendProperties, formatRecommendationReply, formatNoMatchReply } = require('../services/inventory');
const { extractDeterministicFacts, mergeCustomerFacts } = require('../services/customerFacts');
const { runConversationTurn } = require('../services/conversation');

const TENANT_1 = '00000000-0000-4000-8000-000000000001';
const TENANT_2 = '00000000-0000-4000-8000-000000000002';

async function runRegressionTests() {
  console.log('Running Aether Realty RC1 automated regression tests...');

  // Ensure Tenant 2 exists for multi-tenant isolation testing
  await query(
    `INSERT INTO tenants (id, name, business_email, timezone, business_phone, configuration, status)
     VALUES ($1, 'Tenant Two Realty', 'tenant2@example.invalid', 'America/Chicago', '+12145550200', '{}'::jsonb, 'active')
     ON CONFLICT (id) DO NOTHING`,
    [TENANT_2],
  );

  // Insert a property for Tenant 2 in Dallas
  const t2PropId = '00000000-0000-4000-8000-000000000099';
  await withTenant(TENANT_2, async (c) => {
    await c.query(
      `INSERT INTO properties (id, tenant_id, property_name, property_type, city, state, price, bedrooms, bathrooms, availability_status, transaction_type, transaction_type_verified)
       VALUES ($1, $2, 'Tenant 2 Dallas Luxury', 'single_family', 'Dallas', 'TX', 430000, 3, 2, 'available', 'for_sale', true)
       ON CONFLICT (id) DO UPDATE SET availability_status='available', transaction_type='for_sale', transaction_type_verified=true`,
      [t2PropId, TENANT_2],
    );
  });

  // Ensure Tenant 1 has rental property in Dallas or Plano
  const rentalPropId = '00000000-0000-4000-8000-000000000025';
  await withTenant(TENANT_1, async (c) => {
    await c.query(
      `INSERT INTO properties (id, tenant_id, property_name, property_type, city, state, price, bedrooms, bathrooms, availability_status, transaction_type, transaction_type_verified)
       VALUES ($1, $2, 'Dallas Uptown Rental Apt', 'apartment', 'Dallas', 'TX', 1950, 2, 2, 'available', 'for_rent', true)
       ON CONFLICT (id) DO UPDATE SET availability_status='available', transaction_type='for_rent', transaction_type_verified=true, price=1950`,
      [rentalPropId, TENANT_1],
    );
  });

  // ==================================================
  // TEST 1: BUY, Dallas, 2 bedrooms, $350,000, two months
  // ==================================================
  console.log('Running TEST 1...');
  const t1Msg = "Hi, I'm looking to buy a 2-bedroom apartment in Dallas. My budget is $350,000 and I want to move within two months.";
  const t1Facts = extractDeterministicFacts(t1Msg);

  assert.equal(t1Facts.lead_intent, 'BUY', 'TEST 1: Must extract BUY intent');
  assert.equal(t1Facts.buying_intent, 'buy');
  assert.equal(t1Facts.bedrooms, 2, 'TEST 1: Must extract 2 bedrooms');
  assert.equal(t1Facts.budget_max, 350000, 'TEST 1: Must extract budget_max 350000');
  assert.equal(t1Facts.timeline, 'within_2_months', 'TEST 1: Must extract timeline within_2_months');
  assert.equal(t1Facts.property_type, 'apartment', 'TEST 1: Must extract property_type apartment');
  assert.ok(t1Facts.preferred_location.startsWith('Dallas'), 'TEST 1: Must extract location Dallas');

  await withTenant(TENANT_1, async (c) => {
    const matches = await recommendProperties(c, TENANT_1, t1Facts);
    // No 3-bedroom $410,000 listing returned!
    assert.equal(matches.some((p) => Number(p.price) === 410000), false, 'TEST 1: 3-bedroom $410,000 home must NOT be returned');
    assert.equal(matches.some((p) => Number(p.bedrooms) === 3), false, 'TEST 1: 3-bedroom home must NOT be returned');
    assert.equal(matches.some((p) => p.property_name.includes('Oak Street')), false, 'TEST 1: Oak Street must NOT be returned');
    // Deduplication check
    const seen = new Set();
    for (const p of matches) {
      assert.ok(!seen.has(p.id), 'TEST 1: No duplicate listings allowed');
      seen.add(p.id);
    }
  });

  // Verify conversation reply for Test 1
  await withTenant(TENANT_1, async (c) => {
    const turn = await runConversationTurn({
      client: c,
      tenantId: TENANT_1,
      agency: { name: 'Demo Dallas Realty' },
      lead: null,
      conversation: null,
      customer: null,
      channel: 'website',
      text: t1Msg,
      history: [],
      geminiCreds: {},
    });
    assert.doesNotMatch(turn.reply, /Oak Street/, 'TEST 1 reply: Must not recommend Oak Street');
    assert.match(turn.reply, /couldn't find an exact match|do not have a verified match|connect you with an agent/i, 'TEST 1 reply: Must give honest response');
  });

  // ==================================================
  // TEST 2: BUY, Dallas, 3 bedrooms, $450,000
  // ==================================================
  console.log('Running TEST 2...');
  const t2Msg = "I want to purchase a 3-bedroom home in Dallas. My budget is $450,000.";
  const t2Facts = extractDeterministicFacts(t2Msg);
  assert.equal(t2Facts.lead_intent, 'BUY');
  assert.equal(t2Facts.bedrooms, 3);
  assert.equal(t2Facts.budget_max, 450000);

  await withTenant(TENANT_1, async (c) => {
    const matches = await recommendProperties(c, TENANT_1, t2Facts);
    assert.ok(matches.length > 0, 'TEST 2: Should return eligible matching properties');
    for (const p of matches) {
      assert.ok(Number(p.price) <= 450000, `TEST 2: Property ${p.property_name} price exceeds budget: ${p.price}`);
      assert.equal(Number(p.bedrooms), 3, `TEST 2: Property ${p.property_name} bedrooms must be 3, got: ${p.bedrooms}`);
      assert.equal(p.city, 'Dallas', 'TEST 2: City must be Dallas');
      assert.equal(p.availability_status, 'available');
    }
  });

  // ==================================================
  // TEST 3: RENT, Dallas, 2 bedrooms, $2,000 monthly budget
  // ==================================================
  console.log('Running TEST 3...');
  const t3Msg = "Looking to rent a 2-bedroom apartment in Dallas with a $2,000 monthly budget.";
  const t3Facts = extractDeterministicFacts(t3Msg);
  assert.equal(t3Facts.lead_intent, 'RENT', 'TEST 3: Intent must be RENT');
  assert.equal(t3Facts.bedrooms, 2);
  assert.equal(t3Facts.budget_max, 2000);

  await withTenant(TENANT_1, async (c) => {
    const matches = await recommendProperties(c, TENANT_1, t3Facts);
    assert.ok(matches.length > 0, 'TEST 3: Should return rental property');
    for (const p of matches) {
      assert.ok(['for_rent', 'rent', 'both'].includes(p.transaction_type), `TEST 3: Must be rental inventory only, got: ${p.transaction_type}`);
      assert.ok(Number(p.price) <= 2000, 'TEST 3: Price must be within rent budget');
      assert.equal(Number(p.bedrooms), 2, 'TEST 3: Bedrooms must match');
      assert.ok(Number(p.price) < 15000, 'TEST 3: Must not be purchase property');
    }
  });

  // ==================================================
  // TEST 4: SELL, Dallas property
  // ==================================================
  console.log('Running TEST 4...');
  const t4Msg = "I want to sell my property in Dallas.";
  const t4Facts = extractDeterministicFacts(t4Msg);
  assert.equal(t4Facts.lead_intent, 'SELL', 'TEST 4: Intent must be SELL');

  await withTenant(TENANT_1, async (c) => {
    const matches = await recommendProperties(c, TENANT_1, t4Facts);
    assert.equal(matches.length, 0, 'TEST 4: Must return 0 buyer/renter property recommendations for SELL');

    const turn = await runConversationTurn({
      client: c,
      tenantId: TENANT_1,
      agency: { name: 'Demo Dallas Realty' },
      lead: null,
      conversation: null,
      customer: null,
      channel: 'website',
      text: t4Msg,
      history: [],
      geminiCreds: {},
    });
    assert.doesNotMatch(turn.reply, /Here are verified listings/, 'TEST 4 reply: Must not recommend properties to seller');
    assert.match(turn.reply, /sell|valuation|listing specialist/i, 'TEST 4 reply: Must offer selling assistance/valuation');
  });

  // ==================================================
  // TEST 5: BUY, location and budget with no available inventory
  // ==================================================
  console.log('Running TEST 5...');
  const t5Facts = {
    lead_intent: 'BUY',
    buying_intent: 'buy',
    preferred_location: 'Honolulu, HI',
    bedrooms: 5,
    budget_max: 75000,
  };

  await withTenant(TENANT_1, async (c) => {
    const matches = await recommendProperties(c, TENANT_1, t5Facts);
    assert.equal(matches.length, 0, 'TEST 5: Must return empty match list when no inventory matches');

    const noMatchText = formatNoMatchReply(t5Facts);
    assert.match(noMatchText, /couldn't find an exact match/i, 'TEST 5: Honest no-match response');
    assert.match(noMatchText, /connect you with an agent/i, 'TEST 5: Agent handoff offered');
  });

  // ==================================================
  // TEST 6: BUY with missing budget
  // ==================================================
  console.log('Running TEST 6...');
  const t6Msg = "I want to buy a 2-bedroom condo in Dallas.";
  const t6Facts = extractDeterministicFacts(t6Msg);
  assert.equal(t6Facts.lead_intent, 'BUY', 'TEST 6: Intent remains BUY');
  assert.equal(t6Facts.budget_max, undefined, 'TEST 6: Budget must remain unknown');
  assert.equal(t6Facts.budget_min, undefined, 'TEST 6: Budget min must remain unknown');

  // ==================================================
  // TEST 7: Same property returned from multiple query paths
  // ==================================================
  console.log('Running TEST 7...');
  await withTenant(TENANT_1, async (c) => {
    // There are multiple rows of Oak Street Test Home in the database
    const matches = await recommendProperties(c, TENANT_1, {
      lead_intent: 'BUY',
      preferred_location: 'Dallas',
      bedrooms: 3,
      budget_max: 450000,
    });
    const oakStreetMatches = matches.filter((p) => p.property_name.includes('Oak Street'));
    assert.equal(oakStreetMatches.length, 1, 'TEST 7: Exactly ONE unique instance of Oak Street Test Home must be returned');
  });

  // ==================================================
  // TEST 8: Two tenants have properties in the same city
  // ==================================================
  console.log('Running TEST 8...');
  await withTenant(TENANT_1, async (c) => {
    const matches = await recommendProperties(c, TENANT_1, {
      lead_intent: 'BUY',
      preferred_location: 'Dallas',
      bedrooms: 3,
      budget_max: 500000,
    });
    // Must NOT contain Tenant 2's property!
    assert.equal(matches.some((p) => p.id === t2PropId), false, 'TEST 8: Tenant 2 property must NEVER be returned for Tenant 1');
    assert.ok(matches.every((p) => p.tenant_id === TENANT_1), 'TEST 8: All returned properties must belong to authenticated tenant');
  });

  // ==================================================
  // TEST 9: Customer first says BUY, then provides a two-month timeline
  // ==================================================
  console.log('Running TEST 9...');
  const initialTurnFacts = extractDeterministicFacts("I want to buy a home in Dallas.");
  assert.equal(initialTurnFacts.lead_intent, 'BUY');

  const secondTurnMsg = "Within two months.";
  const secondTurnExtracted = extractDeterministicFacts(secondTurnMsg, initialTurnFacts);
  // Second turn did not mention intent
  assert.equal(secondTurnExtracted.timeline, 'within_2_months');

  const mergedTurn2 = mergeCustomerFacts(initialTurnFacts, secondTurnExtracted);
  assert.equal(mergedTurn2.lead_intent, 'BUY', 'TEST 9: BUY intent must be preserved');
  assert.equal(mergedTurn2.buying_intent, 'buy', 'TEST 9: buying_intent must be preserved');
  assert.equal(mergedTurn2.timeline, 'within_2_months', 'TEST 9: Timeline must be added without overwriting intent');

  // ==================================================
  // TEST 10: Customer first says BUY, then corrects their intent to RENT
  // ==================================================
  console.log('Running TEST 10...');
  const firstTurn = { lead_intent: 'BUY', buying_intent: 'buy', preferred_location: 'Dallas' };
  const correctionMsg = "Actually, I changed my mind and prefer to rent instead.";
  const correctionExtracted = extractDeterministicFacts(correctionMsg, firstTurn);
  assert.equal(correctionExtracted.lead_intent, 'RENT', 'TEST 10: Correction must produce RENT');

  const correctedMerged = mergeCustomerFacts(firstTurn, correctionExtracted);
  assert.equal(correctedMerged.lead_intent, 'RENT', 'TEST 10: Merged intent must be updated to RENT');
  assert.equal(correctedMerged.buying_intent, 'rent', 'TEST 10: buying_intent must be updated to rent');
  assert.equal(correctedMerged.preferred_location, 'Dallas', 'TEST 10: Previous location must be preserved');

  console.log('All 10 regression tests PASSED successfully!');
}

runRegressionTests().then(() => {
  process.exit(0);
}).catch((err) => {
  console.error('Regression test FAILED:', err);
  process.exit(1);
});
