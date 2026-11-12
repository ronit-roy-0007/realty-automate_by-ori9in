'use strict';

const assert = require('node:assert/strict');
const { encrypt, decrypt, sha256, randomToken } = require('../crypto');

const secret = 'twilio-auth-token-example';
const packed = encrypt(secret);
assert.notEqual(packed, secret);
assert.equal(decrypt(packed), secret);
assert.notEqual(encrypt(secret), packed);
assert.equal(sha256('abc').length, 64);
assert.equal(randomToken().length, 64);
assert.notEqual(randomToken(), randomToken());
console.log('Crypto unit tests passed');
