'use strict';

const crypto = require('node:crypto');

function encryptionKey() {
  const raw = String(process.env.APP_ENCRYPTION_KEY || '').trim();
  if (!raw) {
    if (String(process.env.NODE_ENV || '').toLowerCase() === 'production') {
      throw new Error('APP_ENCRYPTION_KEY is required');
    }
    return crypto.createHash('sha256').update('dev-only-change-me-32-bytes-key!!').digest();
  }
  return crypto.createHash('sha256').update(raw).digest();
}

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

function decrypt(payload) {
  const buf = Buffer.from(String(payload), 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function randomToken() {
  return crypto.randomBytes(32).toString('hex');
}

module.exports = { encrypt, decrypt, sha256, randomToken };
