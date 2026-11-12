'use strict';

const fs = require('node:fs');
const path = require('node:path');

function parseEnv(content) {
  const out = {};
  for (const rawLine of String(content || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index < 1) continue;
    const key = line.slice(0, index).trim();
    let value = line.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!value) continue;
    out[key] = value;
  }
  return out;
}

function loadEnvFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return false;
  const parsed = parseEnv(fs.readFileSync(filePath, 'utf8'));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return true;
}

const ROOT = path.join(__dirname, '../..');
loadEnvFile(path.join(ROOT, '.env'));
loadEnvFile(path.join(__dirname, '../.env'));

const WEAK_DB_PASSWORDS = ['postgres', 'replace-me', 'password', 'admin', 'aether'];
const WEAK_ENCRYPTION_KEYS = [
  'replace-with-a-random-32-byte-secret',
  'dev-only-change-me-32-bytes-key!!',
  'changeme',
];
const WEAK_ADMIN_PASSWORDS = ['ChangeMeNow!23', 'password', 'admin', 'changeme'];

function isProduction() {
  return String(process.env.NODE_ENV || '').toLowerCase() === 'production';
}

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

function isWeakSecret(value, weak = []) {
  const raw = String(value || '').trim();
  if (!raw) return true;
  return weak.includes(raw);
}

function applyDevelopmentDefaults() {
  process.env.DATABASE_HOST = process.env.DATABASE_HOST || '127.0.0.1';
  process.env.DATABASE_PORT = process.env.DATABASE_PORT || '5432';
  process.env.DATABASE_NAME = process.env.DATABASE_NAME || 'real_estate_ai';
  process.env.DATABASE_USER = process.env.DATABASE_USER || 'postgres';
  process.env.PORT = process.env.PORT || '3001';
  process.env.DEFAULT_TIMEZONE = process.env.DEFAULT_TIMEZONE || 'America/Chicago';
  process.env.DATABASE_PASSWORD = process.env.DATABASE_PASSWORD || 'postgres';
  process.env.APP_ENCRYPTION_KEY = process.env.APP_ENCRYPTION_KEY || 'dev-only-change-me-32-bytes-key!!';
  if (!process.env.DEMO_MODE) process.env.DEMO_MODE = 'true';
}

function validateEnv({ throwOnMissing = true, env = process.env } = {}) {
  const missing = [];
  const warnings = [];
  const production = String(env.NODE_ENV || '').toLowerCase() === 'production';

  if (production) {
    if (!env.DATABASE_HOST) missing.push('DATABASE_HOST');
    if (!env.DATABASE_PORT) missing.push('DATABASE_PORT');
    if (!env.DATABASE_NAME) missing.push('DATABASE_NAME');
    if (!env.DATABASE_USER) missing.push('DATABASE_USER');
    if (isWeakSecret(env.DATABASE_PASSWORD, WEAK_DB_PASSWORDS)) {
      missing.push('DATABASE_PASSWORD (unique production password; development defaults are rejected)');
    }
    const key = String(env.APP_ENCRYPTION_KEY || '').trim();
    if (key.length < 32 || isWeakSecret(key, WEAK_ENCRYPTION_KEYS)) {
      missing.push('APP_ENCRYPTION_KEY (unique 32+ character secret, not the example value)');
    }
    if (String(env.DEMO_MODE || '').toLowerCase() === 'true') {
      missing.push('DEMO_MODE must be false in production');
    }
    if (String(env.REQUIRE_WEBHOOK_SIGNATURES || '').toLowerCase() !== 'true') {
      missing.push('REQUIRE_WEBHOOK_SIGNATURES=true is required in production');
    }
    if (!env.CORS_ORIGIN || env.CORS_ORIGIN === '*' || env.CORS_ORIGIN === 'true') {
      missing.push('CORS_ORIGIN (explicit public dashboard origin, not *)');
    }
    if (isWeakSecret(env.BOOTSTRAP_ADMIN_PASSWORD, WEAK_ADMIN_PASSWORDS)) {
      missing.push('BOOTSTRAP_ADMIN_PASSWORD (must not use the documented demo password in production)');
    }
    if (String(env.SEED_DEMO || '').toLowerCase() === 'true') {
      missing.push('SEED_DEMO must not be enabled in production');
    }
    if (String(env.SEED_ON_START || '').toLowerCase() === 'true') {
      missing.push('SEED_ON_START must not be enabled in production');
    }
    if (env.PUBLIC_BASE_URL && !/^https:\/\//i.test(String(env.PUBLIC_BASE_URL))) {
      missing.push('PUBLIC_BASE_URL must be an https URL in production');
    }
    const hasTwilioSecret = Boolean(String(env.TWILIO_AUTH_TOKEN || '').trim());
    const hasMetaSecret = Boolean(String(env.META_APP_SECRET || '').trim());
    if (!hasTwilioSecret && !hasMetaSecret) {
      missing.push('TWILIO_AUTH_TOKEN or META_APP_SECRET (required when webhook signatures are enforced)');
    }
  } else if (env === process.env) {
    applyDevelopmentDefaults();
  }

  if (missing.length) {
    const message = `Unsafe or missing production environment:\n${missing.map((item) => `  - ${item}`).join('\n')}`;
    if (throwOnMissing) {
      const error = new Error(message);
      error.code = 'ENV_INVALID';
      throw error;
    }
  }

  return {
    missing,
    warnings,
    production,
    demoMode: String((env === process.env ? process.env.DEMO_MODE : env.DEMO_MODE) || '').toLowerCase() === 'true',
  };
}

module.exports = {
  parseEnv,
  loadEnvFile,
  validateEnv,
  isProduction,
  demoModeEnabled,
  WEAK_ENCRYPTION_KEYS,
  WEAK_DB_PASSWORDS,
};
