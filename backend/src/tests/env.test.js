'use strict';

const assert = require('node:assert/strict');
const { parseEnv, demoModeEnabled } = require('../env');

const parsed = parseEnv(`
# comment
DATABASE_HOST=127.0.0.1
DATABASE_PASSWORD="secret value"
EMPTY=
`);
assert.equal(parsed.DATABASE_HOST, '127.0.0.1');
assert.equal(parsed.DATABASE_PASSWORD, 'secret value');
assert.equal(parsed.EMPTY, undefined);

process.env.DEMO_MODE = 'true';
assert.equal(demoModeEnabled(), true);
process.env.DEMO_MODE = 'false';
assert.equal(demoModeEnabled(), false);

const { validateEnv } = require('../env');
const prod = validateEnv({
  throwOnMissing: false,
  env: {
    NODE_ENV: 'production',
    DATABASE_PASSWORD: 'postgres',
    APP_ENCRYPTION_KEY: 'dev-only-change-me-32-bytes-key!!',
    DEMO_MODE: 'true',
    CORS_ORIGIN: '*',
    REQUIRE_WEBHOOK_SIGNATURES: 'false',
  },
});
assert.equal(prod.production, true);
assert.ok(prod.missing.some((item) => item.includes('DATABASE_PASSWORD')));
assert.ok(prod.missing.some((item) => item.includes('APP_ENCRYPTION_KEY')));
assert.ok(prod.missing.some((item) => item.includes('DEMO_MODE')));
assert.ok(prod.missing.some((item) => item.includes('CORS_ORIGIN')));
assert.ok(prod.missing.some((item) => item.includes('REQUIRE_WEBHOOK_SIGNATURES')));

const httpsBlocked = validateEnv({
  throwOnMissing: false,
  env: {
    NODE_ENV: 'production',
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: '5432',
    DATABASE_NAME: 'real_estate_ai',
    DATABASE_USER: 'aether',
    DATABASE_PASSWORD: 'unique-prod-password-not-weak',
    APP_ENCRYPTION_KEY: 'unique-production-encryption-key-32b',
    DEMO_MODE: 'false',
    CORS_ORIGIN: 'https://crm.example.invalid',
    REQUIRE_WEBHOOK_SIGNATURES: 'true',
    BOOTSTRAP_ADMIN_PASSWORD: 'unique-admin-password',
    PUBLIC_BASE_URL: 'http://crm.example.invalid',
    TWILIO_AUTH_TOKEN: 'unique-twilio-token',
  },
});
assert.ok(httpsBlocked.missing.some((item) => item.includes('PUBLIC_BASE_URL')));

const seedBlocked = validateEnv({
  throwOnMissing: false,
  env: {
    NODE_ENV: 'production',
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: '5432',
    DATABASE_NAME: 'real_estate_ai',
    DATABASE_USER: 'aether',
    DATABASE_PASSWORD: 'unique-prod-password-not-weak',
    APP_ENCRYPTION_KEY: 'unique-production-encryption-key-32b',
    DEMO_MODE: 'false',
    CORS_ORIGIN: 'https://crm.example.invalid',
    REQUIRE_WEBHOOK_SIGNATURES: 'true',
    BOOTSTRAP_ADMIN_PASSWORD: 'unique-admin-password',
    SEED_DEMO: 'true',
    SEED_ON_START: 'true',
    TWILIO_AUTH_TOKEN: 'unique-twilio-token',
  },
});
assert.ok(seedBlocked.missing.some((item) => item.includes('SEED_DEMO')));
assert.ok(seedBlocked.missing.some((item) => item.includes('SEED_ON_START')));

const webhookSecretBlocked = validateEnv({
  throwOnMissing: false,
  env: {
    NODE_ENV: 'production',
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: '5432',
    DATABASE_NAME: 'real_estate_ai',
    DATABASE_USER: 'aether',
    DATABASE_PASSWORD: 'unique-prod-password-not-weak',
    APP_ENCRYPTION_KEY: 'unique-production-encryption-key-32b',
    DEMO_MODE: 'false',
    CORS_ORIGIN: 'https://crm.example.invalid',
    REQUIRE_WEBHOOK_SIGNATURES: 'true',
    BOOTSTRAP_ADMIN_PASSWORD: 'unique-admin-password',
  },
});
assert.ok(webhookSecretBlocked.missing.some((item) => item.includes('TWILIO_AUTH_TOKEN') || item.includes('META_APP_SECRET')));

const complete = validateEnv({
  throwOnMissing: false,
  env: {
    NODE_ENV: 'production',
    DATABASE_HOST: '127.0.0.1',
    DATABASE_PORT: '5432',
    DATABASE_NAME: 'real_estate_ai',
    DATABASE_USER: 'aether',
    DATABASE_PASSWORD: 'unique-prod-password-not-weak',
    APP_ENCRYPTION_KEY: 'unique-production-encryption-key-32b',
    DEMO_MODE: 'false',
    CORS_ORIGIN: 'https://crm.example.invalid',
    REQUIRE_WEBHOOK_SIGNATURES: 'true',
    BOOTSTRAP_ADMIN_PASSWORD: 'unique-admin-password',
    PUBLIC_BASE_URL: 'https://crm.example.invalid',
    TWILIO_AUTH_TOKEN: 'unique-twilio-token',
  },
});
assert.equal(complete.missing.length, 0);

let threw = false;
try {
  validateEnv({
    throwOnMissing: true,
    env: { NODE_ENV: 'production', DATABASE_PASSWORD: 'postgres' },
  });
} catch (error) {
  threw = error.code === 'ENV_INVALID';
}
assert.equal(threw, true);

console.log('Env loader unit tests passed');
