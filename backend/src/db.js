'use strict';

require('./env');
const { Pool } = require('pg');

const production = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
const sslEnabled = String(process.env.DATABASE_SSL || '').toLowerCase() === 'true'
  || String(process.env.PGSSLMODE || '').toLowerCase() === 'require';

const pool = new Pool({
  ...(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : process.env.AETHER_TEST_DATABASE_URL ? { connectionString: process.env.AETHER_TEST_DATABASE_URL } : {}),
  host: process.env.DATABASE_HOST || '127.0.0.1',
  port: Number(process.env.DATABASE_PORT || 5432),
  database: process.env.DATABASE_NAME || 'real_estate_ai',
  user: process.env.DATABASE_USER || 'postgres',
  password: process.env.DATABASE_PASSWORD || 'postgres',
  max: 10,
  ssl: sslEnabled ? { rejectUnauthorized: String(process.env.DATABASE_SSL_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false' } : false,
  connectionTimeoutMillis: production ? 10_000 : 5_000,
});

async function withTenant(tenantId, fn, client) {
  const owned = !client;
  const c = client || await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    try { await c.query('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  } finally {
    if (owned) c.release();
  }
}

pool.on('error', (error) => {
  console.error('PostgreSQL pool error', error.message);
});

async function query(text, params) {
  return pool.query(text, params);
}

module.exports = { pool, withTenant, query };
