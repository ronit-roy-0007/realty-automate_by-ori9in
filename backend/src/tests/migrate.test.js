'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { FILES } = require('../migrate');

const root = path.join(__dirname, '../../..');
const dir = path.join(root, 'database');
const migrateSrc = fs.readFileSync(path.join(__dirname, '../migrate.js'), 'utf8');
const sql015 = fs.readFileSync(path.join(dir, '015_tenant_reference_guards.sql'), 'utf8');
const sql002 = fs.readFileSync(path.join(dir, '002_indexes_constraints.sql'), 'utf8');

assert.deepEqual(FILES, [
  '001_initial_schema.sql',
  '002_indexes_constraints.sql',
  '003_rls_policies.sql',
  '005_qualification_reliability.sql',
  '006_platform_completion.sql',
  '007_auth_lookup_policies.sql',
  '008_multi_intent.sql',
  '009_followup_lifecycle.sql',
  '010_voice_realtime.sql',
  '011_voice_compliance.sql',
  '012_voice_providers.sql',
  '013_rls_backend_role.sql',
  '014_rls_require_tenant_context.sql',
  '015_tenant_reference_guards.sql',
  '016_property_transaction_type.sql',
  '017_property_transaction_verification.sql',
  '018_mls_and_compliance.sql',
]);

assert.equal(FILES.includes('004_seed_demo_data.sql'), false);
assert.match(migrateSrc, /015_tenant_reference_guards\.sql/);
assert.match(migrateSrc, /schema_migrations/);
assert.match(migrateSrc, /Skip \$\{file\} \(already applied\)/);

for (const file of FILES) {
  assert.equal(fs.existsSync(path.join(dir, file)), true, `missing ${file}`);
}

assert.match(sql015, /CREATE OR REPLACE FUNCTION app_assert_same_tenant_reference/);
assert.match(sql015, /call_record_id/);
assert.match(sql015, /listing_agent_id/);
assert.match(sql015, /property_images/);
assert.match(sql015, /conversation_sessions/);
assert.match(sql015, /voice_sessions/);
assert.match(sql015, /outbound_call_jobs/);
assert.match(sql015, /CREATE TRIGGER assert_same_tenant_%I/);
assert.match(sql015, /to_regclass/);
assert.match(sql015, /IF reference_id IS NULL THEN/);
assert.match(sql015, /ERRCODE = '23503'/);
assert.match(sql015, /ERRCODE = '23514'/);
assert.doesNotMatch(sql015, /DROP TABLE/i);
assert.doesNotMatch(sql015, /TRUNCATE/i);
assert.doesNotMatch(sql015, /DELETE FROM/i);

assert.match(sql002, /call_record_id/);
assert.match(sql002, /CREATE TRIGGER assert_same_tenant_%I/);

console.log('Migration 015 unit tests passed');
