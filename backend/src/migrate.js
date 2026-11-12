'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pool } = require('./db');

const FILES = [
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
];

async function migrate() {
  const dir = path.join(__dirname, '../../database');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  for (const file of FILES) {
    const applied = await pool.query('SELECT 1 FROM schema_migrations WHERE filename=$1', [file]);
    if (applied.rowCount) {
      console.log(`Skip ${file} (already applied)`);
      continue;
    }
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await pool.query(sql);
    await pool.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    console.log(`Applied ${file}`);
  }
}

if (require.main === module) {
  const { validateEnv } = require('./env');
  validateEnv();
  migrate()
    .then(async () => {
      await pool.end();
      process.exit(0);
    })
    .catch(async (error) => {
      console.error(error);
      try { await pool.end(); } catch { /* ignore */ }
      process.exit(1);
    });
}

module.exports = { migrate, FILES };
