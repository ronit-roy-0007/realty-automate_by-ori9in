'use strict';

const assert = require('node:assert/strict');
const { recommendProperties } = require('../services/inventory');

async function main() {
  let calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/information_schema\.columns/.test(sql)) return { rows: [{ '?column?': 1 }] };
      return { rows: [
        { id: 'rent-1', tenant_id: 'tenant-1', property_name: 'Dallas Rental', city: 'Dallas', state: 'TX', price: 1900, bedrooms: 2, bathrooms: 2, availability_status: 'available', transaction_type: 'for_rent', transaction_type_verified: true },
      ] };
    },
  };

  assert.deepEqual(await recommendProperties(client, 'tenant-1', {}), [], 'Unknown intent must not default to BUY');
  assert.equal(calls.length, 0, 'Unknown intent should not query inventory');

  const matches = await recommendProperties(client, 'tenant-1', {
    lead_intent: 'RENT', preferred_location: 'Dallas, TX', bedrooms: 2, budget_max: 2000,
  });
  assert.equal(matches.length, 1);
  assert.equal(matches[0].transaction_type, 'for_rent');
  const inventoryQuery = calls.find((call) => /FROM properties p/.test(call.sql));
  assert.ok(inventoryQuery);
  assert.match(inventoryQuery.sql, /p\.transaction_type_verified = true/);
  assert.match(inventoryQuery.sql, /p\.transaction_type IN \('for_rent', 'rent', 'both'\)/);
  assert.match(inventoryQuery.sql, /p\.bedrooms >= \$7/);
  assert.doesNotMatch(inventoryQuery.sql, /p\.price < 15000|property_name ILIKE '%rental%'/);
  assert.equal(inventoryQuery.params[0], 'tenant-1');

  calls = [];
  const noMigrationClient = {
    async query(sql) {
      calls.push(sql);
      return { rows: [] };
    },
  };
  assert.deepEqual(await recommendProperties(noMigrationClient, 'tenant-1', { lead_intent: 'BUY' }), [], 'Missing transaction_type schema must fail closed');
  assert.equal(calls.length, 1, 'Must not query listings without transaction_type schema');
  console.log('Inventory matching safety tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
