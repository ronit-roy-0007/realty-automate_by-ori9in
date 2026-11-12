'use strict';

function normalizePhone(value) {
  const normalized = String(value || '').replace(/^whatsapp:/i, '').replace(/[^0-9+]/g, '').replace(/^00/, '+');
  return normalized && /[0-9]/.test(normalized) ? normalized : null;
}

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return email && email.includes('@') ? email : null;
}

async function lookupBySession(client, tenantId, sessionKey) {
  if (!sessionKey) return null;
  const bySession = await client.query(
    `SELECT * FROM customers
     WHERE tenant_id=$1 AND archived_at IS NULL AND metadata->>'session_id'=$2
     ORDER BY updated_at DESC LIMIT 1`,
    [tenantId, sessionKey],
  );
  return bySession.rows[0] || null;
}

async function findOrCreateCustomer(client, tenantId, { fullName, email, phone, channel, consent, metadata, sessionId }) {
  const normalizedPhone = phone ? normalizePhone(phone) : null;
  const normalizedEmail = email ? normalizeEmail(email) : null;
  const sessionKey = sessionId ? String(sessionId) : (metadata && metadata.session_id ? String(metadata.session_id) : null);
  const displayName = fullName && String(fullName).trim().length >= 2
    ? String(fullName).trim()
    : (sessionKey && !normalizedPhone && !normalizedEmail ? 'Website visitor' : null);
  const mergedMeta = {
    first_contact_channel: channel || 'website',
    ...(metadata || {}),
    ...(sessionKey ? { session_id: sessionKey } : {}),
  };
  if (!normalizedPhone && !normalizedEmail && !displayName && !sessionKey) {
    const err = new Error('email, phone, full name or session is required to identify a customer');
    err.status = 422;
    throw err;
  }

  let row = null;
  if (normalizedEmail || normalizedPhone) {
    const existing = await client.query(
      `SELECT * FROM customers
       WHERE tenant_id=$1 AND archived_at IS NULL
         AND (
           (normalized_email=$2 AND $2 IS NOT NULL)
           OR (normalized_phone=$3 AND $3 IS NOT NULL)
         )
       ORDER BY updated_at DESC
       LIMIT 1`,
      [tenantId, normalizedEmail, normalizedPhone],
    );
    row = existing.rows[0] || null;
  }
  if (!row && sessionKey) row = await lookupBySession(client, tenantId, sessionKey);
  if (row) {
    const consentPatch = consent && typeof consent === 'object' ? consent : {};
    await client.query(
      `UPDATE customers SET
         full_name = COALESCE($3, full_name),
         email = COALESCE($4, email),
         phone = COALESCE($5, phone),
         normalized_email = COALESCE($6, normalized_email),
         normalized_phone = COALESCE($7, normalized_phone),
         metadata = COALESCE(metadata, '{}'::jsonb) || $8::jsonb,
         consent_state = COALESCE(consent_state, '{}'::jsonb) || $9::jsonb,
         updated_at = now()
       WHERE tenant_id=$1 AND id=$2`,
      [
        tenantId, row.id,
        displayName && displayName !== 'Website visitor' ? displayName : null,
        email || null,
        phone || null,
        normalizedEmail,
        normalizedPhone,
        JSON.stringify(mergedMeta),
        JSON.stringify(consentPatch),
      ],
    );
    return {
      ...row,
      id: row.id,
      created: false,
      consent_state: { ...(row.consent_state || {}), ...consentPatch },
    };
  }

  const inserted = await client.query(
    `INSERT INTO customers (tenant_id, full_name, email, phone, normalized_email, normalized_phone, consent_state, metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [
      tenantId,
      displayName,
      email || null,
      phone || null,
      normalizedEmail,
      normalizedPhone,
      JSON.stringify(consent || {}),
      JSON.stringify(mergedMeta),
    ],
  );
  if (inserted.rows[0]) return { ...inserted.rows[0], created: true };

  const raced = await client.query(
    `SELECT * FROM customers
     WHERE tenant_id=$1 AND archived_at IS NULL
       AND ((normalized_email=$2 AND $2 IS NOT NULL) OR (normalized_phone=$3 AND $3 IS NOT NULL))
     LIMIT 1`,
    [tenantId, normalizedEmail, normalizedPhone],
  );
  if (raced.rows[0]) return { ...raced.rows[0], created: false };
  const sessionRace = await lookupBySession(client, tenantId, sessionKey);
  if (sessionRace) return { ...sessionRace, created: false };
  const err = new Error('Unable to create or match customer');
  err.status = 422;
  throw err;
}

async function findOrCreateOpenLead(client, tenantId, customerId, source, extras = {}) {
  const existing = await client.query(
    `SELECT * FROM leads
     WHERE tenant_id=$1 AND customer_id=$2 AND lead_status NOT IN ('converted','lost','archived')
     ORDER BY updated_at DESC
     LIMIT 1`,
    [tenantId, customerId],
  );
  if (existing.rows[0]) return existing.rows[0];
  const created = await client.query(
    `INSERT INTO leads (tenant_id, customer_id, source, lead_status, lead_intent, lead_temperature, intent_category, qualification_status)
     VALUES ($1,$2,$3,'new',$4,'PENDING','PENDING','pending')
     RETURNING *`,
    [tenantId, customerId, source || 'other', extras.lead_intent || 'UNKNOWN'],
  );
  return created.rows[0];
}

async function findOrCreateConversation(client, tenantId, { customerId, leadId, channel, externalId }) {
  if (externalId) {
    const byExternal = await client.query(
      `SELECT * FROM conversations WHERE tenant_id=$1 AND channel=$2 AND external_conversation_id=$3 LIMIT 1`,
      [tenantId, channel, externalId],
    );
    if (byExternal.rows[0]) return byExternal.rows[0];
  }
  const open = await client.query(
    `SELECT * FROM conversations
     WHERE tenant_id=$1 AND customer_id=$2 AND channel=$3 AND closed_at IS NULL
     ORDER BY updated_at DESC LIMIT 1`,
    [tenantId, customerId, channel],
  );
  if (open.rows[0]) return open.rows[0];
  const created = await client.query(
    `INSERT INTO conversations (tenant_id, customer_id, lead_id, channel, conversation_status, last_message_at, external_conversation_id)
     VALUES ($1,$2,$3,$4,'ai_active', now(), $5)
     RETURNING *`,
    [tenantId, customerId, leadId || null, channel, externalId || null],
  );
  return created.rows[0];
}

module.exports = {
  normalizePhone,
  normalizeEmail,
  findOrCreateCustomer,
  findOrCreateOpenLead,
  findOrCreateConversation,
};
