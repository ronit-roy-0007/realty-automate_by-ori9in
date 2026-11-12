'use strict';

require('./env');
const { query, withTenant } = require('./db');
const { hashPassword } = require('./auth');
const crypto = require('node:crypto');

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000030';

function isProduction() {
  return String(process.env.NODE_ENV || '').toLowerCase() === 'production';
}

function seedDemoEnabled() {
  if (isProduction()) return false;
  return String(process.env.SEED_DEMO || 'true').toLowerCase() !== 'false';
}

async function ensureBootstrapAdmin() {
  const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || 'owner@demo.local').toLowerCase();
  const existing = await query(
    'SELECT id, email FROM users WHERE normalized_email=$1 LIMIT 1',
    [email],
  );
  if (existing.rows[0]) {
    return {
      userId: existing.rows[0].id,
      email,
      created: false,
      passwordReset: false,
    };
  }

  const anyUser = await query('SELECT id FROM users LIMIT 1');
  if (anyUser.rows[0] && isProduction()) {
    return { userId: null, email, created: false, passwordReset: false, skipped: true };
  }

  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD || 'ChangeMeNow!23';
  const passwordHash = await hashPassword(password);
  const userId = isProduction() ? crypto.randomUUID() : USER_ID;
  await query(
    `INSERT INTO users (id, email, normalized_email, password_hash, full_name, status)
     VALUES ($1,$2,$3,$4,'Agency Owner','active')
     ON CONFLICT (normalized_email) DO NOTHING`,
    [userId, email, email, passwordHash],
  );
  const inserted = await query('SELECT id FROM users WHERE normalized_email=$1 LIMIT 1', [email]);
  return { userId: inserted.rows[0].id, email, created: true, passwordReset: false };
}

async function seedDemoData(userId, email) {
  await withTenant(TENANT_ID, async (c) => {
    await c.query(
      `INSERT INTO tenants (id, name, business_email, timezone, business_phone, configuration, status)
       VALUES ($1,'Demo Dallas Realty','demo@example.invalid','America/Chicago','+12145550100','{}'::jsonb,'active')
       ON CONFLICT (id) DO NOTHING`,
      [TENANT_ID],
    );
    await c.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, role, status)
       VALUES ($1,$2,'owner','active')
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET role='owner', status='active'`,
      [TENANT_ID, userId],
    );

    const apiKey = process.env.BOOTSTRAP_API_KEY || 'rea_demo_' + crypto.randomBytes(12).toString('hex');
    const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
    await c.query(
      `INSERT INTO tenant_api_keys (tenant_id, name, key_prefix, key_hash, scopes, status)
       VALUES ($1,'Website ingest',$2,$3,'["webhook:ingest"]'::jsonb,'active')
       ON CONFLICT (tenant_id, key_hash) DO NOTHING`,
      [TENANT_ID, apiKey.slice(0, 12), keyHash],
    );

    await c.query(
      `INSERT INTO tenant_integrations (tenant_id, provider, integration_type, status, configuration)
       VALUES
         ($1,'gemini','llm','pending','{}'::jsonb),
         ($1,'twilio','messaging','pending','{}'::jsonb),
         ($1,'whatsapp','messaging','pending','{}'::jsonb),
         ($1,'google_calendar','calendar','pending','{}'::jsonb)
       ON CONFLICT DO NOTHING`,
      [TENANT_ID],
    );

    await c.query(
      `INSERT INTO agents (id, tenant_id, name, email, phone, role, calendar_id, specialization, service_areas, intent_focus, status)
       VALUES
         ('00000000-0000-4000-8000-000000000010',$1,'Avery Buyer','buyer@example.invalid','+12145550101','agent','demo-calendar@example.invalid','["single_family","first_time_buyer"]'::jsonb,'["Dallas","Plano","Irving"]'::jsonb,'["BUY"]'::jsonb,'active'),
         ('00000000-0000-4000-8000-000000000011',$1,'Sam Lister','seller@example.invalid','+12145550102','agent','demo-calendar-sell@example.invalid','["listing","seller"]'::jsonb,'["Dallas","Fort Worth"]'::jsonb,'["SELL"]'::jsonb,'active'),
         ('00000000-0000-4000-8000-000000000012',$1,'Riley Rentals','rental@example.invalid','+12145550103','agent','demo-calendar-rent@example.invalid','["rental","tenant"]'::jsonb,'["Dallas","Plano"]'::jsonb,'["RENT"]'::jsonb,'active'),
         ('00000000-0000-4000-8000-000000000013',$1,'Morgan Property Mgmt','pm@example.invalid','+12145550104','agent','demo-calendar-pm@example.invalid','["property_management","landlord"]'::jsonb,'["Dallas"]'::jsonb,'["RENT_OUT"]'::jsonb,'active'),
         ('00000000-0000-4000-8000-000000000014',$1,'Quinn Investments','invest@example.invalid','+12145550105','agent','demo-calendar-invest@example.invalid','["investment","1031"]'::jsonb,'["Dallas","Austin"]'::jsonb,'["INVEST"]'::jsonb,'active')
       ON CONFLICT (id) DO UPDATE SET
         intent_focus=EXCLUDED.intent_focus,
         specialization=EXCLUDED.specialization,
         service_areas=EXCLUDED.service_areas,
         status='active'`,
      [TENANT_ID],
    );

    await c.query(
      `INSERT INTO properties (id, tenant_id, property_name, external_listing_id, property_type, address, city, state, price, bedrooms, bathrooms, description, features, availability_status, listing_url, transaction_type, transaction_type_verified)
       VALUES
         ('00000000-0000-4000-8000-000000000020',$1,'Demo Family Home','DEMO-001','single_family','100 Example Street','Dallas','TX',425000,3,2,'Demo listing for local workflow tests only.','["garage","yard"]'::jsonb,'available','https://example.invalid/demo-listing','for_sale',true),
         ('00000000-0000-4000-8000-000000000021',$1,'Plano Rental Condo','DEMO-002','condo','220 Legacy Drive','Plano','TX',2100,2,2,'Demo rental listing for RENT pipeline tests. Monthly rent stored as price.','["pool","gym"]'::jsonb,'available','https://example.invalid/demo-rental','for_rent',true),
         ('00000000-0000-4000-8000-000000000022',$1,'Irving Investment Duplex','DEMO-003','multi_family','18 Belt Line Road','Irving','TX',389000,4,3,'Demo investment listing for INVEST pipeline tests.','["duplex","cash_flow"]'::jsonb,'available','https://example.invalid/demo-invest','for_sale',true)
       ON CONFLICT (id) DO UPDATE SET
         transaction_type=EXCLUDED.transaction_type,
         transaction_type_verified=true`,
      [TENANT_ID],
    );

    await c.query(
      `UPDATE tenants SET configuration = configuration || $2::jsonb WHERE id=$1`,
      [TENANT_ID, JSON.stringify({
        greeting: 'Thank you for contacting Demo Dallas Realty. How can I help you today?',
        agency_profile: {
          name: 'Demo Dallas Realty',
          markets: ['Dallas', 'Plano', 'Irving'],
          specialties: ['first-time buyers', 'family homes'],
        },
        business_hours: { timezone: 'America/Chicago', weekdays: '09:00-18:00', saturday: '10:00-14:00', sunday: 'closed' },
        escalation: { keywords: ['human', 'agent', 'manager'], after_hours: true },
        fallback_message: 'A licensed agent will follow up with you shortly.',
        voice: {
          transfer_timeout_seconds: 20,
          silence_ms: 900,
          max_call_seconds: 600,
        },
      })],
    );

    console.log(JSON.stringify({
      tenant_id: TENANT_ID,
      admin_email: email,
      website_api_key_prefix: apiKey.slice(0, 12),
      password_reset: false,
      note: 'Existing administrator passwords are never overwritten. Generate ingest keys from the dashboard if needed.',
    }, null, 2));
  });
}

async function seed() {
  if (isProduction() && String(process.env.SEED_DEMO || '').toLowerCase() === 'true') {
    throw new Error('SEED_DEMO is forbidden in production');
  }

  const admin = await ensureBootstrapAdmin();
  if (admin.skipped) {
    console.log(JSON.stringify({
      skipped: true,
      reason: 'production already has users; refusing demo seed and password reset',
    }));
    return admin;
  }

  if (seedDemoEnabled() && admin.userId) {
    await seedDemoData(admin.userId, admin.email);
  } else {
    console.log(JSON.stringify({
      seeded_demo: false,
      admin_email: admin.email,
      admin_created: admin.created,
      password_reset: false,
      reason: isProduction() ? 'production bootstrap only; demo rows disabled' : 'SEED_DEMO=false',
    }));
  }
  return admin;
}

if (require.main === module) {
  const { validateEnv } = require('./env');
  validateEnv({ throwOnMissing: isProduction() });
  seed().then(async () => {
    const { pool } = require('./db');
    await pool.end();
    process.exit(0);
  }).catch(async (error) => {
    console.error(error);
    try { const { pool } = require('./db'); await pool.end(); } catch { /* ignore */ }
    process.exit(1);
  });
}

module.exports = { seed, ensureBootstrapAdmin, seedDemoEnabled };
