'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const seedSrc = fs.readFileSync(path.join(__dirname, '../seed.js'), 'utf8');
assert.doesNotMatch(seedSrc, /ON CONFLICT \(normalized_email\) DO UPDATE SET password_hash/);
assert.match(seedSrc, /Existing administrator passwords are never overwritten/);
assert.match(seedSrc, /SEED_DEMO is forbidden in production/);
assert.match(seedSrc, /ON CONFLICT \(normalized_email\) DO NOTHING/);

assert.match(seedSrc, /function seedDemoEnabled\(\) \{\s*if \(isProduction\(\)\) return false;/s);

const entry = fs.readFileSync(path.join(__dirname, '../../../deploy/docker-entrypoint.sh'), 'utf8');
assert.match(entry, /node src\/migrate\.js/);
assert.match(entry, /Refusing to seed on production container start/);
assert.match(entry, /exec node src\/index\.js/);
assert.doesNotMatch(entry, /node src\/seed\.js && node src\/index/);

const dockerfile = fs.readFileSync(path.join(__dirname, '../../../Dockerfile'), 'utf8');
assert.match(dockerfile, /docker-entrypoint\.sh/);
assert.doesNotMatch(dockerfile, /node src\/seed\.js && node src\/index\.js/);

console.log('Seed security unit tests passed');
