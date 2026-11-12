'use strict';

const bcrypt = require('bcryptjs');
const { withTenant, query } = require('./db');
const { sha256, randomToken } = require('./crypto');

const SESSION_HOURS = 12;

async function hashPassword(password) {
  return bcrypt.hash(password, 12);
}

async function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash);
}

async function createSession(userId, tenantId) {
  const token = randomToken();
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 3600 * 1000);
  await withTenant(tenantId, async (c) => {
    await c.query(
      `INSERT INTO session_tokens (user_id, tenant_id, token_hash, expires_at)
       VALUES ($1,$2,$3,$4)`,
      [userId, tenantId, tokenHash, expiresAt.toISOString()],
    );
  });
  return { token, expiresAt };
}

async function requireAuth(req, res, next) {
  try {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : req.headers['x-session-token'];
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  const tokenHash = sha256(token);
  const { rows } = await query(
    `SELECT s.user_id, s.tenant_id, s.expires_at, u.full_name, u.email, u.status AS user_status, tm.role
     FROM session_tokens s
     JOIN users u ON u.id = s.user_id
     JOIN tenant_memberships tm ON tm.user_id = s.user_id AND tm.tenant_id = s.tenant_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND tm.status = 'active'
     LIMIT 1`,
    [tokenHash],
  );
  if (!rows[0] || rows[0].user_status !== 'active') {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
  req.auth = {
    userId: rows[0].user_id,
    tenantId: rows[0].tenant_id,
    role: rows[0].role,
    name: rows[0].full_name,
    email: rows[0].email,
  };
  next();
  } catch (error) {
    next(error);
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.auth) return res.status(401).json({ error: 'Authentication required' });
    if (!roles.includes(req.auth.role)) return res.status(403).json({ error: 'Insufficient permissions' });
    next();
  };
}

module.exports = { hashPassword, verifyPassword, createSession, requireAuth, requireRole };
