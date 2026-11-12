'use strict';

const express = require('express');
const multer = require('multer');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { withTenant, query } = require('../db');
const { requireAuth, requireRole, verifyPassword, createSession } = require('../auth');
const { encrypt, decrypt, sha256 } = require('../crypto');
const { sendTwilio, sendMeta } = require('../services/messaging');
const { extractAndScore, persistQualification, scheduleFollowup } = require('../services/qualification');
const { recommendProperties } = require('../services/inventory');
const { listAvailability, createCalendarEvent } = require('../services/calendar');
const { placeTwilioCall } = require('../services/messaging');
const { handleGatherTurn, persistCallContext, createLiveSession } = require('../services/voice/session');
const { enqueueOutboundCall } = require('../services/voice/outbound');
const { assertCanPlaceOutbound } = require('../services/voice/tcpa');
const { runConversationTurn } = require('../services/conversation');
const { findOrCreateCustomer, findOrCreateOpenLead, findOrCreateConversation } = require('../services/identity');
const { discoverAccessibleModels } = require('../services/geminiModels');
const { getCachedHealth, clearHealthCache } = require('../services/health');

const router = express.Router();
const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, '../../uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${path.extname(file.originalname)}`),
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)) return cb(new Error('Only JPEG, PNG, WebP or GIF images are allowed'));
    cb(null, true);
  },
});

function tenant(req) { return req.auth.tenantId; }

router.post('/auth/login', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const requestedTenantId = req.body?.tenant_id ? String(req.body.tenant_id).trim() : null;
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    const userRes = await query(
      `SELECT * FROM users WHERE normalized_email=$1 AND status='active' LIMIT 1`,
      [email],
    );
    const user = userRes.rows[0];
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const memberships = await query(
      `SELECT tm.tenant_id, tm.role, t.name AS tenant_name, t.status AS tenant_status
       FROM tenant_memberships tm
       JOIN tenants t ON t.id=tm.tenant_id
       WHERE tm.user_id=$1 AND tm.status='active' AND t.status IN ('active','trial')
       ORDER BY tm.created_at ASC`,
      [user.id],
    );
    if (!memberships.rows.length) {
      return res.status(403).json({ error: 'No active tenant workspace found for this account' });
    }
    const chosen = requestedTenantId
      ? memberships.rows.find((m) => m.tenant_id === requestedTenantId) || memberships.rows[0]
      : memberships.rows[0];
    const session = await createSession(user.id, chosen.tenant_id);
    await query('UPDATE users SET last_login_at=now() WHERE id=$1', [user.id]);
    res.json({
      token: session.token,
      expires_at: session.expiresAt,
      user: {
        id: user.id,
        name: user.full_name,
        email: user.email,
        role: chosen.role,
        tenant_id: chosen.tenant_id,
        tenant_name: chosen.tenant_name,
      },
      available_tenants: memberships.rows.map((m) => ({
        tenant_id: m.tenant_id,
        tenant_name: m.tenant_name,
        role: m.role,
      })),
    });
  } catch (error) { next(error); }
});

router.post('/auth/logout', requireAuth, async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    await withTenant(tenant(req), async (c) => {
      await c.query('UPDATE session_tokens SET revoked_at=now() WHERE token_hash=$1', [sha256(token)]);
    });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.auth });
});

router.get('/overview', requireAuth, async (req, res, next) => {
  try {
    const data = await withTenant(tenant(req), async (c) => {
      const t = tenant(req);
      const totals = await c.query(
        `SELECT
           (SELECT count(*) FROM leads WHERE tenant_id=$1) AS total_leads,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND coalesce(lead_temperature, intent_category)='HOT') AS hot,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND coalesce(lead_temperature, intent_category)='MEDIUM') AS medium,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND coalesce(lead_temperature, intent_category)='COLD') AS cold,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND coalesce(lead_temperature, intent_category)='PENDING') AS pending,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND lead_intent='BUY') AS buyers,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND lead_intent='SELL') AS sellers,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND lead_intent='RENT') AS renters,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND lead_intent='RENT_OUT') AS landlords,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND lead_intent='INVEST') AS investors,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND coalesce(lead_intent,'UNKNOWN')='UNKNOWN') AS unclassified,
            (SELECT count(*) FROM leads WHERE tenant_id=$1 AND lead_status='converted') AS converted,
           (SELECT count(*) FROM appointments WHERE tenant_id=$1 AND status IN ('confirmed','pending_confirmation')) AS appointments,
           (SELECT count(*) FROM messages WHERE tenant_id=$1 AND created_at > now()-interval '7 days') AS messages_7d,
           (SELECT count(*) FROM call_records WHERE tenant_id=$1 AND created_at > now()-interval '7 days') AS calls_7d,
           (SELECT count(*) FROM conversations WHERE tenant_id=$1 AND human_takeover=true AND conversation_status IN ('human_requested','human_active')) AS takeovers`,
        [t],
      );
      const trend = await c.query(
        `SELECT date_trunc('day', created_at)::date AS day, count(*) AS leads
         FROM leads WHERE tenant_id=$1 AND created_at > now()-interval '14 days'
         GROUP BY 1 ORDER BY 1`,
        [t],
      );
      const sources = await c.query(
        `SELECT source, count(*) n FROM leads WHERE tenant_id=$1 GROUP BY source ORDER BY n DESC`,
        [t],
      );
      return { ...totals.rows[0], trend: trend.rows, sources: sources.rows };
    });
    res.json(data);
  } catch (error) { next(error); }
});

router.get('/leads', requireAuth, async (req, res, next) => {
  try {
    const { q, category, status, agent_id, intent, temperature, location, from, to } = req.query;
    const rows = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `SELECT l.*, c.full_name, c.email, c.phone, a.name AS agent_name,
                (SELECT count(*) FROM conversations co WHERE co.lead_id=l.id) AS conversation_count,
                (SELECT fs.sequence_status FROM followup_sequences fs WHERE fs.lead_id=l.id ORDER BY fs.updated_at DESC LIMIT 1) AS followup_status
         FROM leads l
         JOIN customers c ON c.id=l.customer_id
         LEFT JOIN agents a ON a.id=l.assigned_agent_id
         WHERE l.tenant_id=$1
           AND ($2::text IS NULL OR c.full_name ILIKE '%'||$2||'%' OR c.email ILIKE '%'||$2||'%' OR c.phone ILIKE '%'||$2||'%')
           AND ($3::text IS NULL OR coalesce(l.lead_temperature, l.intent_category)=$3)
           AND ($4::text IS NULL OR l.lead_status=$4)
           AND ($5::uuid IS NULL OR l.assigned_agent_id=$5)
           AND ($6::text IS NULL OR coalesce(l.lead_intent,'UNKNOWN')=$6)
           AND ($7::text IS NULL OR l.preferred_location ILIKE '%'||$7||'%')
           AND ($8::timestamptz IS NULL OR l.created_at >= $8::timestamptz)
           AND ($9::timestamptz IS NULL OR l.created_at < $9::timestamptz)
         ORDER BY l.updated_at DESC
         LIMIT 200`,
        [tenant(req), q || null, temperature || category || null, status || null, agent_id || null, intent || null, location || null, from || null, to || null],
      );
      return result.rows;
    });
    res.json({ leads: rows });
  } catch (error) { next(error); }
});

router.get('/pipeline', requireAuth, async (req, res, next) => {
  try {
    const data = await withTenant(tenant(req), async (c) => {
      const t = tenant(req);
      const intents = await c.query(
        `SELECT coalesce(lead_intent,'UNKNOWN') AS intent,
                count(*) AS total,
                count(*) FILTER (WHERE coalesce(lead_temperature, intent_category)='HOT') AS hot,
                count(*) FILTER (WHERE coalesce(lead_temperature, intent_category)='MEDIUM') AS medium,
                count(*) FILTER (WHERE coalesce(lead_temperature, intent_category)='COLD') AS cold,
                count(*) FILTER (WHERE coalesce(lead_temperature, intent_category)='PENDING') AS pending,
                count(*) FILTER (WHERE assigned_agent_id IS NOT NULL) AS assigned,
                count(*) FILTER (WHERE lead_status='converted') AS converted,
                round(avg(qualification_progress)) AS avg_progress
         FROM leads WHERE tenant_id=$1
         GROUP BY 1`,
        [t],
      );
      return { pipelines: intents.rows };
    });
    res.json(data);
  } catch (error) { next(error); }
});

router.get('/leads/:id', requireAuth, async (req, res, next) => {
  try {
    const data = await withTenant(tenant(req), async (c) => {
      const lead = await c.query(
        `SELECT l.*, c.full_name, c.email, c.phone, c.consent_state, a.name AS agent_name
         FROM leads l JOIN customers c ON c.id=l.customer_id LEFT JOIN agents a ON a.id=l.assigned_agent_id
         WHERE l.tenant_id=$1 AND l.id=$2`,
        [tenant(req), req.params.id],
      );
      if (!lead.rows[0]) return null;
      const history = await c.query('SELECT * FROM lead_score_history WHERE tenant_id=$1 AND lead_id=$2 ORDER BY created_at DESC LIMIT 20', [tenant(req), req.params.id]);
      const assignments = await c.query('SELECT aa.*, a.name AS agent_name FROM agent_assignments aa LEFT JOIN agents a ON a.id=aa.agent_id WHERE aa.tenant_id=$1 AND aa.lead_id=$2 ORDER BY aa.created_at DESC', [tenant(req), req.params.id]);
      const calls = await c.query(
        `SELECT id, provider, direction, call_status, outcome, duration, summary, from_phone, to_phone, created_at
         FROM call_records WHERE tenant_id=$1 AND lead_id=$2 ORDER BY created_at DESC LIMIT 20`,
        [tenant(req), req.params.id],
      );
      return { lead: lead.rows[0], score_history: history.rows, assignments: assignments.rows, calls: calls.rows };
    });
    if (!data) return res.status(404).json({ error: 'Lead not found' });
    res.json(data);
  } catch (error) { next(error); }
});

router.patch('/leads/:id', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const allowed = ['lead_status', 'assigned_agent_id', 'preferred_location', 'property_type', 'budget_min', 'budget_max', 'bedrooms', 'bathrooms', 'buying_intent', 'purchase_timeline', 'lead_intent', 'estimated_value', 'expected_selling_price', 'property_condition', 'ownership_readiness', 'expected_rent', 'availability_date', 'lease_duration', 'move_in_date', 'investment_strategy', 'investment_horizon', 'investment_objectives'];
    const sets = [];
    const values = [tenant(req), req.params.id];
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'transaction_type')) {
      if (!['for_sale', 'for_rent', 'both', 'sale', 'rent'].includes(String(req.body.transaction_type))) {
        return res.status(400).json({ error: 'Invalid transaction_type' });
      }
      values.push(true);
      sets.push(`transaction_type_verified=$${values.length}`);
    }
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) {
        values.push(req.body[key]);
        sets.push(`${key}=$${values.length}`);
      }
    }
    if (!sets.length) return res.status(400).json({ error: 'No updatable fields' });
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(`UPDATE leads SET ${sets.join(',')}, updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`, values);
      await c.query(
        `INSERT INTO audit_logs (tenant_id, actor_type, actor_id, action, entity_type, entity_id, details)
         VALUES ($1,'user',$2,'lead_updated','lead',$3,$4::jsonb)`,
        [tenant(req), req.auth.userId, req.params.id, JSON.stringify(req.body || {})],
      );
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Lead not found' });
    res.json({ lead: row });
  } catch (error) { next(error); }
});

router.get('/inbox', requireAuth, async (req, res, next) => {
  try {
    const rows = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `SELECT co.*, cu.full_name, cu.phone, cu.email, l.intent_category, l.intent_score,
                (SELECT message_content FROM messages m WHERE m.conversation_id=co.id ORDER BY created_at DESC LIMIT 1) AS last_message
         FROM conversations co
         JOIN customers cu ON cu.id=co.customer_id
         LEFT JOIN leads l ON l.id=co.lead_id
         WHERE co.tenant_id=$1
         ORDER BY COALESCE(co.last_message_at, co.updated_at) DESC
         LIMIT 200`,
        [tenant(req)],
      );
      return result.rows;
    });
    res.json({ conversations: rows });
  } catch (error) { next(error); }
});

router.get('/inbox/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const rows = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `SELECT * FROM messages WHERE tenant_id=$1 AND conversation_id=$2 ORDER BY created_at ASC LIMIT 500`,
        [tenant(req), req.params.id],
      );
      await c.query('UPDATE conversations SET unread_count=0 WHERE tenant_id=$1 AND id=$2', [tenant(req), req.params.id]);
      return result.rows;
    });
    res.json({ messages: rows });
  } catch (error) { next(error); }
});

router.get('/customers', requireAuth, async (req, res, next) => {
  try {
    const { q } = req.query;
    const rows = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `SELECT c.id, c.full_name, c.email, c.phone, c.consent_state, c.created_at,
                (SELECT count(*) FROM leads l WHERE l.customer_id=c.id) AS lead_count
         FROM customers c
         WHERE c.tenant_id=$1 AND c.archived_at IS NULL
           AND ($2::text IS NULL OR c.full_name ILIKE '%'||$2||'%' OR c.email ILIKE '%'||$2||'%' OR c.phone ILIKE '%'||$2||'%')
         ORDER BY c.updated_at DESC LIMIT 200`,
        [tenant(req), q || null],
      );
      return result.rows;
    });
    res.json({ customers: rows });
  } catch (error) { next(error); }
});

router.post('/customers/:id/archive', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res, next) => {
  try {
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `UPDATE customers SET archived_at=now(), updated_at=now()
         WHERE tenant_id=$1 AND id=$2 AND archived_at IS NULL RETURNING *`,
        [tenant(req), req.params.id],
      );
      if (result.rows[0]) {
        await c.query(
          `UPDATE leads SET lead_status='archived', updated_at=now()
           WHERE tenant_id=$1 AND customer_id=$2 AND lead_status NOT IN ('converted','archived')`,
          [tenant(req), req.params.id],
        );
        await c.query(
          `INSERT INTO audit_logs (tenant_id, actor_type, actor_id, action, entity_type, entity_id, details)
           VALUES ($1,'user',$2,'customer_archived','customer',$3,'{}'::jsonb)`,
          [tenant(req), req.auth.userId, req.params.id],
        );
      }
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Customer not found' });
    res.json({ customer: row });
  } catch (error) { next(error); }
});

router.post('/leads/:id/assign', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const agentId = req.body?.agent_id || null;
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `UPDATE leads SET assigned_agent_id=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenant(req), req.params.id, agentId],
      );
      if (result.rows[0] && agentId) {
        await c.query(
          `INSERT INTO agent_assignments (tenant_id, lead_id, agent_id, assignment_type, reason, assigned_by)
           VALUES ($1,$2,$3,'manual','dashboard',$4)`,
          [tenant(req), req.params.id, agentId, req.auth.userId],
        );
      }
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Lead not found' });
    res.json({ lead: row });
  } catch (error) { next(error); }
});

router.post('/inbox/:id/reply', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const body = String(req.body?.message || '').trim();
    if (!body) return res.status(400).json({ error: 'message is required' });
    const saved = await withTenant(tenant(req), async (c) => {
      const conv = await c.query('SELECT * FROM conversations WHERE tenant_id=$1 AND id=$2', [tenant(req), req.params.id]);
      if (!conv.rows[0]) return null;
      const customer = await c.query('SELECT * FROM customers WHERE id=$1', [conv.rows[0].customer_id]);
      const channel = conv.rows[0].channel;
      let providerMessageId = null;
      let status = 'queued';
      try {
        if (channel === 'whatsapp' || channel === 'sms') {
          const twilio = await c.query("SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider='twilio'", [tenant(req)]);
          const meta = await c.query("SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider='whatsapp'", [tenant(req)]);
          if (twilio.rows[0]) {
            const creds = JSON.parse(decrypt(twilio.rows[0].encrypted_payload));
            providerMessageId = await sendTwilio({
              accountSid: creds.account_sid, authToken: creds.auth_token,
              from: creds.whatsapp_from || creds.sms_from, to: customer.rows[0].phone, body, channel,
            });
            status = providerMessageId ? 'sent' : 'queued';
          } else if (meta.rows[0] && channel === 'whatsapp') {
            const creds = JSON.parse(decrypt(meta.rows[0].encrypted_payload));
            providerMessageId = await sendMeta({
              phoneNumberId: creds.phone_number_id, accessToken: creds.access_token,
              graphVersion: creds.graph_version, to: customer.rows[0].phone, body,
            });
            status = providerMessageId ? 'sent' : 'queued';
          }
        }
      } catch (error) {
        status = 'failed';
      }
      const msg = await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, external_message_id, delivery_status)
         VALUES ($1,$2,'outbound',$3,$4,$5,$6) RETURNING *`,
        [tenant(req), req.params.id, channel, body, providerMessageId, status],
      );
      await c.query('UPDATE conversations SET last_message_at=now(), human_takeover=true, conversation_status=$3 WHERE id=$1 AND tenant_id=$2', [req.params.id, tenant(req), 'human_active']);
      return msg.rows[0];
    });
    if (!saved) return res.status(404).json({ error: 'Conversation not found' });
    res.json({ message: saved });
  } catch (error) { next(error); }
});

router.post('/inbox/:id/takeover', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const resume = Boolean(req.body?.resume_ai);
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `UPDATE conversations SET human_takeover=$3, conversation_status=$4, updated_at=now()
         WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenant(req), req.params.id, !resume, resume ? 'ai_resumed' : 'human_active'],
      );
      if (!resume && result.rows[0]?.lead_id) {
        await c.query(
          `UPDATE followup_sequences
           SET sequence_status='cancelled', pause_reason='human_takeover', processing_started_at=NULL,
               last_provider_status='cancelled', updated_at=now()
           WHERE tenant_id=$1 AND lead_id=$2 AND sequence_status IN ('active','paused')`,
          [tenant(req), result.rows[0].lead_id],
        );
        await c.query(
          `UPDATE followup_logs SET status='cancelled', error_message='human_takeover'
           WHERE tenant_id=$1 AND lead_id=$2 AND status IN ('scheduled','pending','processing','sending')`,
          [tenant(req), result.rows[0].lead_id],
        );
      }
      await c.query(
        `INSERT INTO audit_logs (tenant_id, actor_type, actor_id, action, entity_type, entity_id, details)
         VALUES ($1,'user',$2,$3,'conversation',$4,'{}'::jsonb)`,
        [tenant(req), req.auth.userId, resume ? 'ai_resumed' : 'human_takeover', req.params.id],
      );
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Conversation not found' });
    res.json({ conversation: row });
  } catch (error) { next(error); }
});

router.post('/receptionist/chat', requireAuth, async (req, res, next) => {
  try {
    const text = String(req.body?.message || '').trim();
    if (!text) return res.status(400).json({ error: 'message is required' });
    const sessionId = req.body?.session_id || crypto.randomUUID();
    const result = await withTenant(tenant(req), async (c) => {
      const found = await findOrCreateCustomer(c, tenant(req), {
        fullName: req.body?.full_name || (req.auth.role === 'customer' ? req.auth.name : null),
        email: req.body?.email || (req.auth.role === 'customer' ? req.auth.email : null),
        phone: req.body?.phone,
        channel: 'website',
        sessionId,
        metadata: { session_id: sessionId, source: 'dashboard_playground' },
      });
      const lead = await findOrCreateOpenLead(c, tenant(req), found.id, 'website');
      const conversation = await findOrCreateConversation(c, tenant(req), {
        customerId: found.id, leadId: lead.id, channel: 'website', externalId: sessionId,
      });
      await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
         VALUES ($1,$2,'inbound','website',$3,'received')`,
        [tenant(req), conversation.id, text],
      );
      if (conversation.human_takeover) {
        return { conversation_id: conversation.id, human_takeover: true, reply: null, lead_id: lead.id, session_id: sessionId };
      }
      const agencyRow = await c.query('SELECT * FROM tenants WHERE id=$1', [tenant(req)]);
      const gemini = await c.query("SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider='gemini'", [tenant(req)]);
      const calendar = await c.query("SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider='google_calendar'", [tenant(req)]);
      let geminiCreds = { api_key: process.env.GEMINI_API_KEY || process.env.USER_LLM_API_KEY, model: process.env.GEMINI_MODEL, fallback_model: process.env.GEMINI_FALLBACK_MODEL };
      let calendarCreds = {};
      if (gemini.rows[0]) {
        try { geminiCreds = { ...geminiCreds, ...JSON.parse(decrypt(gemini.rows[0].encrypted_payload)) }; } catch { /* keep env */ }
      }
      if (calendar.rows[0]) {
        try { calendarCreds = JSON.parse(decrypt(calendar.rows[0].encrypted_payload)); } catch { calendarCreds = {}; }
      }
      const hist = await c.query(
        `SELECT direction, message_content AS text, created_at AS at FROM messages
         WHERE tenant_id=$1 AND conversation_id=$2 ORDER BY created_at DESC LIMIT 20`,
        [tenant(req), conversation.id],
      );
      const leadProfile = await c.query('SELECT * FROM leads WHERE id=$1', [lead.id]);
      const turn = await runConversationTurn({
        client: c,
        tenantId: tenant(req),
        agency: agencyRow.rows[0],
        lead: leadProfile.rows[0],
        conversation,
        customer: found,
        channel: 'website',
        text,
        history: hist.rows.slice().reverse(),
        geminiCreds,
        calendarCreds,
      });
      await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
         VALUES ($1,$2,'outbound','website',$3,'sent')`,
        [tenant(req), conversation.id, turn.reply],
      );
      await c.query(`UPDATE conversations SET last_message_at=now(), updated_at=now() WHERE id=$1`, [conversation.id]);
      return {
        conversation_id: conversation.id,
        lead_id: turn.lead?.id || lead.id,
        session_id: sessionId,
        reply: turn.reply,
        escalate: turn.escalate,
        lead_intent: turn.lead?.lead_intent || turn.facts?.lead_intent,
        lead_temperature: turn.lead?.lead_temperature,
        lead_score: turn.lead?.intent_score,
        facts: turn.facts,
      };
    });
    res.json(result);
  } catch (error) { next(error); }
});

router.get(['/receptionist', '/company-info'], requireAuth, async (req, res, next) => {
  try {
    const data = await withTenant(tenant(req), async (c) => {
      const t = await c.query('SELECT id, name, business_email, business_phone, timezone, configuration FROM tenants WHERE id=$1', [tenant(req)]);
      return t.rows[0];
    });
    res.json({ tenant: data });
  } catch (error) { next(error); }
});

router.put(['/receptionist', '/company-info'], requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res, next) => {
  try {
    const { name, business_email, business_phone, timezone, configuration } = req.body || {};
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `UPDATE tenants SET
           name=COALESCE($2,name), business_email=COALESCE($3,business_email),
           business_phone=COALESCE($4,business_phone), timezone=COALESCE($5,timezone),
           configuration=COALESCE(configuration, '{}'::jsonb) || COALESCE($6::jsonb, '{}'::jsonb), updated_at=now()
         WHERE id=$1 RETURNING id, name, business_email, business_phone, timezone, configuration`,
        [tenant(req), name || null, business_email || null, business_phone || null, timezone || null, configuration ? JSON.stringify(configuration) : null],
      );
      return result.rows[0];
    });
    res.json({ tenant: row });
  } catch (error) { next(error); }
});

router.get('/properties', requireAuth, async (req, res, next) => {
  try {
    const { q, status, type } = req.query;
    const rows = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `SELECT p.*,
                (SELECT json_agg(json_build_object('id',i.id,'storage_path',i.storage_path,'sort_order',i.sort_order) ORDER BY i.sort_order)
                 FROM property_images i WHERE i.property_id=p.id) AS images
         FROM properties p
         WHERE p.tenant_id=$1 AND p.archived_at IS NULL
           AND ($2::text IS NULL OR p.property_name ILIKE '%'||$2||'%' OR p.city ILIKE '%'||$2||'%' OR p.address ILIKE '%'||$2||'%')
           AND ($3::text IS NULL OR p.availability_status=$3)
           AND ($4::text IS NULL OR p.property_type=$4)
         ORDER BY p.updated_at DESC LIMIT 200`,
        [tenant(req), q || null, status || null, type || null],
      );
      return result.rows;
    });
    res.json({ properties: rows });
  } catch (error) { next(error); }
});

router.post('/properties', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.property_name) return res.status(400).json({ error: 'property_name is required' });
    const txType = String(b.transaction_type || '').trim();
    if (!['for_sale', 'for_rent', 'both', 'sale', 'rent'].includes(txType)) {
      return res.status(400).json({ error: 'transaction_type must be explicitly selected as for_sale, for_rent, or both' });
    }
    const row = await withTenant(tenant(req), async (c) => {
      // Deduplicate if external_listing_id or name/city already exists
      if (b.external_listing_id) {
        const found = await c.query('SELECT * FROM properties WHERE tenant_id=$1 AND external_listing_id=$2 AND archived_at IS NULL LIMIT 1', [tenant(req), b.external_listing_id]);
        if (found.rows[0]) {
          const verified = await c.query(
            'UPDATE properties SET transaction_type=$3, transaction_type_verified=true, updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *',
            [tenant(req), found.rows[0].id, txType],
          );
          return verified.rows[0];
        }
      }
      const existing = await c.query('SELECT * FROM properties WHERE tenant_id=$1 AND property_name=$2 AND city=$3 AND (address=$4 OR ($4::text IS NULL AND address IS NULL)) AND archived_at IS NULL LIMIT 1', [tenant(req), b.property_name, b.city || null, b.address || null]);
      if (existing.rows[0]) {
        const verified = await c.query(
          'UPDATE properties SET transaction_type=$3, transaction_type_verified=true, updated_at=now() WHERE tenant_id=$1 AND id=$2 RETURNING *',
          [tenant(req), existing.rows[0].id, txType],
        );
        return verified.rows[0];
      }

      const result = await c.query(
        `INSERT INTO properties (tenant_id, property_name, external_listing_id, property_type, address, city, state, postal_code, country, price, bedrooms, bathrooms, square_feet, year_built, hoa_fee, lot_size_acres, mls_id, listing_broker_name, description, features, availability_status, listing_url, listing_agent_id, transaction_type, transaction_type_verified)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22,$23,$24,true)
         RETURNING *`,
        [tenant(req), b.property_name, b.external_listing_id || null, b.property_type || null, b.address || null, b.city || null, b.state || null, b.postal_code || null, b.country || null, b.price || null, b.bedrooms || null, b.bathrooms || null, b.square_feet || null, b.year_built || null, b.hoa_fee || null, b.lot_size_acres || null, b.mls_id || null, b.listing_broker_name || null, b.description || null, JSON.stringify(b.features || []), b.availability_status || 'available', b.listing_url || null, b.listing_agent_id || null, txType],
      );
      return result.rows[0];
    });
    res.status(201).json({ property: row });
  } catch (error) { next(error); }
});

router.patch('/properties/:id', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const allowed = ['property_name', 'external_listing_id', 'property_type', 'address', 'city', 'state', 'postal_code', 'country', 'price', 'bedrooms', 'bathrooms', 'square_feet', 'year_built', 'hoa_fee', 'lot_size_acres', 'mls_id', 'listing_broker_name', 'description', 'availability_status', 'listing_url', 'listing_agent_id', 'transaction_type'];
    const sets = [];
    const values = [tenant(req), req.params.id];
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'transaction_type')) {
      if (!['for_sale', 'for_rent', 'both', 'sale', 'rent'].includes(String(req.body.transaction_type))) {
        return res.status(400).json({ error: 'Invalid transaction_type' });
      }
      values.push(true);
      sets.push(`transaction_type_verified=$${values.length}`);
    }
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) {
        values.push(req.body[key]);
        sets.push(`${key}=$${values.length}`);
      }
    }
    if (req.body?.features) {
      values.push(JSON.stringify(req.body.features));
      sets.push(`features=$${values.length}::jsonb`);
    }
    if (!sets.length) return res.status(400).json({ error: 'No updatable fields' });
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(`UPDATE properties SET ${sets.join(',')} WHERE tenant_id=$1 AND id=$2 RETURNING *`, values);
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Property not found' });
    res.json({ property: row });
  } catch (error) { next(error); }
});

router.post('/properties/:id/archive', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res, next) => {
  try {
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `UPDATE properties SET archived_at=now(), availability_status='off_market', updated_at=now()
         WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenant(req), req.params.id],
      );
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Property not found' });
    res.json({ property: row });
  } catch (error) { next(error); }
});

router.post('/properties/:id/images', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), upload.single('image'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'image file is required' });
    const buffer = fs.readFileSync(req.file.path);
    const isJpeg = buffer.length >= 3 && buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF;
    const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47;
    const isGif = buffer.length >= 4 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38;
    const isWebp = buffer.length >= 12 && buffer.toString('utf8', 0, 4) === 'RIFF' && buffer.toString('utf8', 8, 12) === 'WEBP';
    if (!isJpeg && !isPng && !isGif && !isWebp) {
      try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
      return res.status(400).json({ error: 'Invalid image signature. Only authentic JPEG, PNG, GIF, or WebP files are permitted.' });
    }
    const row = await withTenant(tenant(req), async (c) => {
      const property = await c.query('SELECT id FROM properties WHERE tenant_id=$1 AND id=$2 AND archived_at IS NULL', [tenant(req), req.params.id]);
      if (!property.rows[0]) return null;
      const result = await c.query(
        `INSERT INTO property_images (tenant_id, property_id, storage_path, original_filename, content_type, byte_size, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6, COALESCE((SELECT max(sort_order)+1 FROM property_images WHERE property_id=$2),0))
         RETURNING *`,
        [tenant(req), req.params.id, `/uploads/${req.file.filename}`, req.file.originalname, req.file.mimetype, req.file.size],
      );
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Property not found' });
    res.status(201).json({ image: row });
  } catch (error) { next(error); }
});

router.get('/leads/:id/matches', requireAuth, async (req, res, next) => {
  try {
    const rows = await withTenant(tenant(req), async (c) => {
      const lead = await c.query('SELECT * FROM leads WHERE tenant_id=$1 AND id=$2', [tenant(req), req.params.id]);
      if (!lead.rows[0]) return null;
      return recommendProperties(c, tenant(req), lead.rows[0], 12);
    });
    if (!rows) return res.status(404).json({ error: 'Lead not found' });
    res.json({ properties: rows });
  } catch (error) { next(error); }
});

router.get('/inventory/matches', requireAuth, async (req, res, next) => {
  try {
    const rows = await withTenant(tenant(req), async (c) => recommendProperties(c, tenant(req), {
      preferred_location: req.query.location,
      property_type: req.query.type,
      budget_min: req.query.budget_min ? Number(req.query.budget_min) : null,
      budget_max: req.query.budget_max ? Number(req.query.budget_max) : null,
      bedrooms: req.query.bedrooms ? Number(req.query.bedrooms) : null,
      bathrooms: req.query.bathrooms ? Number(req.query.bathrooms) : null,
    }, 20));
    res.json({ properties: rows });
  } catch (error) { next(error); }
});

router.get('/appointments/availability', requireAuth, async (req, res, next) => {
  try {
    const start = req.query.start || new Date().toISOString();
    const end = req.query.end || new Date(Date.now() + 7 * 86400000).toISOString();
    const data = await withTenant(tenant(req), async (c) => {
      const vault = await c.query("SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider='google_calendar'", [tenant(req)]);
      let credentials = {};
      if (vault.rows[0]) {
        try { credentials = JSON.parse(decrypt(vault.rows[0].encrypted_payload)); } catch { credentials = {}; }
      }
      const busy = await c.query(
        `SELECT start_time, end_time FROM appointments
         WHERE tenant_id=$1 AND status IN ('pending_confirmation','confirmed')
           AND start_time < $3 AND end_time > $2
           AND ($4::uuid IS NULL OR agent_id=$4)`,
        [tenant(req), start, end, req.query.agent_id || null],
      );
      return listAvailability({
        credentials,
        start,
        end,
        timezone: req.query.timezone || 'America/Chicago',
        busyRanges: busy.rows.map((row) => ({ start: row.start_time, end: row.end_time })),
      });
    });
    res.json(data);
  } catch (error) { next(error); }
});

router.get('/appointments', requireAuth, async (req, res, next) => {
  try {
    const rows = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `SELECT a.*, c.full_name AS customer_name, c.email AS customer_email, ag.name AS agent_name
         FROM appointments a
         JOIN customers c ON c.id=a.customer_id
         LEFT JOIN agents ag ON ag.id=a.agent_id
         WHERE a.tenant_id=$1
         ORDER BY a.start_time DESC LIMIT 200`,
        [tenant(req)],
      );
      return result.rows;
    });
    res.json({ appointments: rows });
  } catch (error) { next(error); }
});

router.post('/appointments', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.customer_id || !b.start_time || !b.end_time || !b.timezone || !b.appointment_type) {
      return res.status(400).json({ error: 'customer_id, start_time, end_time, timezone and appointment_type are required' });
    }
    const row = await withTenant(tenant(req), async (c) => {
      const category = b.appointment_category || (['tour', 'showing'].includes(String(b.appointment_type).toLowerCase()) ? 'showing' : 'consultation');
      const agreementRequired = b.buyer_agreement_required !== undefined ? Boolean(b.buyer_agreement_required) : (category === 'showing');
      const agreementSigned = Boolean(b.buyer_agreement_signed);
      const result = await c.query(
        `INSERT INTO appointments (tenant_id, customer_id, lead_id, agent_id, appointment_type, appointment_category, buyer_agreement_required, buyer_agreement_signed, start_time, end_time, timezone, status, booking_source, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb) RETURNING *`,
        [tenant(req), b.customer_id, b.lead_id || null, b.agent_id || null, b.appointment_type, category, agreementRequired, agreementSigned, b.start_time, b.end_time, b.timezone, b.status || 'pending_confirmation', b.booking_source || 'dashboard', JSON.stringify(b.metadata || {})],
      );
      if (b.lead_id) {
        await c.query(`UPDATE leads SET lead_status='appointment_pending', updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenant(req), b.lead_id]);
      }
      const vault = await c.query("SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider='google_calendar'", [tenant(req)]);
      if (vault.rows[0]) {
        try {
          const credentials = JSON.parse(decrypt(vault.rows[0].encrypted_payload));
          const customer = await c.query('SELECT email, full_name FROM customers WHERE id=$1', [b.customer_id]);
          const event = await createCalendarEvent({
            credentials,
            summary: `Aether Realty ${b.appointment_type} — ${customer.rows[0]?.full_name || 'customer'}`,
            description: `Booked from dashboard. Lead ${b.lead_id || 'n/a'}.`,
            start: b.start_time,
            end: b.end_time,
            timezone: b.timezone,
            attendees: [customer.rows[0]?.email].filter(Boolean),
          });
          if (event?.id) {
            await c.query(
              `UPDATE appointments SET calendar_event_id=$3, calendar_provider=$4 WHERE tenant_id=$1 AND id=$2`,
              [tenant(req), result.rows[0].id, event.id, event.provider || 'google_calendar'],
            );
            result.rows[0].calendar_event_id = event.id;
            result.rows[0].calendar_simulated = Boolean(event.simulated);
          }
        } catch (error) {
          result.rows[0].calendar_warning = String(error.message || error).slice(0, 200);
        }
      }
      return result.rows[0];
    });
    res.status(201).json({ appointment: row });
  } catch (error) { next(error); }
});

router.patch('/appointments/:id', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const allowed = ['status', 'start_time', 'end_time', 'timezone', 'agent_id', 'appointment_type', 'appointment_category', 'buyer_agreement_required', 'buyer_agreement_signed', 'calendar_event_id'];
    const sets = [];
    const values = [tenant(req), req.params.id];
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'transaction_type')) {
      if (!['for_sale', 'for_rent', 'both', 'sale', 'rent'].includes(String(req.body.transaction_type))) {
        return res.status(400).json({ error: 'Invalid transaction_type' });
      }
      values.push(true);
      sets.push(`transaction_type_verified=$${values.length}`);
    }
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) {
        values.push(req.body[key]);
        sets.push(`${key}=$${values.length}`);
      }
    }
    if (!sets.length) return res.status(400).json({ error: 'No updatable fields' });
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(`UPDATE appointments SET ${sets.join(',')} WHERE tenant_id=$1 AND id=$2 RETURNING *`, values);
      if (result.rows[0]?.lead_id && req.body.status === 'confirmed') {
        await c.query(`UPDATE leads SET lead_status='appointment_booked' WHERE tenant_id=$1 AND id=$2`, [tenant(req), result.rows[0].lead_id]);
      }
      if (result.rows[0]?.lead_id && req.body.status === 'cancelled') {
        await c.query(`UPDATE leads SET lead_status='working' WHERE tenant_id=$1 AND id=$2 AND lead_status IN ('appointment_pending','appointment_booked')`, [tenant(req), result.rows[0].lead_id]);
      }
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Appointment not found' });
    res.json({ appointment: row });
  } catch (error) { next(error); }
});

router.get('/agents', requireAuth, async (req, res, next) => {
  try {
    const rows = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `SELECT a.*,
                (SELECT count(*) FROM leads l WHERE l.assigned_agent_id=a.id AND l.lead_status NOT IN ('converted','lost','archived')) AS open_leads,
                (SELECT count(*) FROM appointments ap WHERE ap.agent_id=a.id AND ap.status IN ('confirmed','completed')) AS appointments
         FROM agents a WHERE a.tenant_id=$1 ORDER BY a.name`,
        [tenant(req)],
      );
      return result.rows;
    });
    res.json({ agents: rows });
  } catch (error) { next(error); }
});

router.post('/agents', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.name) return res.status(400).json({ error: 'name is required' });
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `INSERT INTO agents (tenant_id, name, email, phone, role, calendar_id, specialization, service_areas, availability_configuration, intent_focus, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11) RETURNING *`,
        [tenant(req), b.name, b.email || null, b.phone || null, b.role || 'agent', b.calendar_id || null, JSON.stringify(b.specialization || []), JSON.stringify(b.service_areas || []), JSON.stringify(b.availability_configuration || {}), JSON.stringify(b.intent_focus || []), b.status || 'active'],
      );
      return result.rows[0];
    });
    res.status(201).json({ agent: row });
  } catch (error) { next(error); }
});

router.patch('/agents/:id', requireAuth, requireRole('owner', 'admin', 'manager'), async (req, res, next) => {
  try {
    const allowed = ['name', 'email', 'phone', 'role', 'calendar_id', 'status'];
    const sets = [];
    const values = [tenant(req), req.params.id];
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'transaction_type')) {
      if (!['for_sale', 'for_rent', 'both', 'sale', 'rent'].includes(String(req.body.transaction_type))) {
        return res.status(400).json({ error: 'Invalid transaction_type' });
      }
      values.push(true);
      sets.push(`transaction_type_verified=$${values.length}`);
    }
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, key)) {
        values.push(req.body[key]);
        sets.push(`${key}=$${values.length}`);
      }
    }
    for (const jsonKey of ['specialization', 'service_areas', 'availability_configuration', 'intent_focus']) {
      if (req.body?.[jsonKey]) {
        values.push(JSON.stringify(req.body[jsonKey]));
        sets.push(`${jsonKey}=$${values.length}::jsonb`);
      }
    }
    if (!sets.length) return res.status(400).json({ error: 'No updatable fields' });
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(`UPDATE agents SET ${sets.join(',')} WHERE tenant_id=$1 AND id=$2 RETURNING *`, values);
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Agent not found' });
    res.json({ agent: row });
  } catch (error) { next(error); }
});

router.get('/followups', requireAuth, async (req, res, next) => {
  try {
    const data = await withTenant(tenant(req), async (c) => {
      const sequences = await c.query(
        `SELECT fs.*, l.intent_category, c.full_name FROM followup_sequences fs
         JOIN leads l ON l.id=fs.lead_id JOIN customers c ON c.id=l.customer_id
         WHERE fs.tenant_id=$1 ORDER BY fs.next_followup_at NULLS LAST LIMIT 200`,
        [tenant(req)],
      );
      const logs = await c.query(
        `SELECT fl.*, c.full_name FROM followup_logs fl
         JOIN leads l ON l.id=fl.lead_id JOIN customers c ON c.id=l.customer_id
         WHERE fl.tenant_id=$1 ORDER BY fl.scheduled_at DESC LIMIT 200`,
        [tenant(req)],
      );
      return { sequences: sequences.rows, logs: logs.rows };
    });
    res.json(data);
  } catch (error) { next(error); }
});

router.post('/followups', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const leadId = req.body?.lead_id;
    const channel = req.body?.channel || 'sms';
    if (!leadId) return res.status(400).json({ error: 'lead_id is required' });
    const row = await withTenant(tenant(req), async (c) => {
      const lead = await c.query('SELECT * FROM leads WHERE tenant_id=$1 AND id=$2', [tenant(req), leadId]);
      if (!lead.rows[0]) return null;
      return scheduleFollowup(c, tenant(req), lead.rows[0], channel);
    });
    if (!row) return res.status(409).json({ error: 'Lead not found or a follow-up sequence already exists' });
    res.status(201).json({ sequence: row });
  } catch (error) { next(error); }
});

router.post('/followups/run', requireAuth, requireRole('owner', 'admin', 'manager'), async (_req, res, next) => {
  try {
    const { processDueFollowups } = require('../services/followupWorker');
    const results = await processDueFollowups();
    res.json({ ran: true, results });
  } catch (error) { next(error); }
});

router.get('/calls', requireAuth, async (req, res, next) => {
  try {
    const rows = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `SELECT cr.*, cu.full_name, cu.phone, l.lead_intent, l.lead_temperature, l.intent_score, a.name AS agent_name
         FROM call_records cr
         LEFT JOIN customers cu ON cu.id=cr.customer_id
         LEFT JOIN leads l ON l.id=cr.lead_id
         LEFT JOIN agents a ON a.id=COALESCE(cr.assigned_agent_id, l.assigned_agent_id)
         WHERE cr.tenant_id=$1
         ORDER BY cr.created_at DESC
         LIMIT 200`,
        [tenant(req)],
      );
      return result.rows;
    });
    res.json({ calls: rows });
  } catch (error) { next(error); }
});

router.get('/calls/:id', requireAuth, async (req, res, next) => {
  try {
    const data = await withTenant(tenant(req), async (c) => {
      const call = await c.query(
        `SELECT cr.*, cu.full_name, cu.phone, cu.email, l.lead_intent, l.lead_temperature, l.intent_score, a.name AS agent_name
         FROM call_records cr
         LEFT JOIN customers cu ON cu.id=cr.customer_id
         LEFT JOIN leads l ON l.id=cr.lead_id
         LEFT JOIN agents a ON a.id=COALESCE(cr.assigned_agent_id, l.assigned_agent_id)
         WHERE cr.tenant_id=$1 AND cr.id=$2`,
        [tenant(req), req.params.id],
      );
      if (!call.rows[0]) return null;
      const messages = call.rows[0].conversation_id
        ? (await c.query(
          `SELECT direction, message_content, created_at FROM messages
           WHERE tenant_id=$1 AND conversation_id=$2 ORDER BY created_at ASC LIMIT 200`,
          [tenant(req), call.rows[0].conversation_id],
        )).rows
        : [];
      return { call: call.rows[0], messages };
    });
    if (!data) return res.status(404).json({ error: 'Call not found' });
    res.json(data);
  } catch (error) { next(error); }
});

router.post('/voice/simulate', requireAuth, async (req, res, next) => {
  try {
    const text = String(req.body?.message || '').trim();
    const callSid = String(req.body?.call_sid || `sim_${crypto.randomUUID()}`);
    const from = String(req.body?.from || '+12145550999');
    if (!text) return res.status(400).json({ error: 'message is required' });
    const result = await persistCallContext({
      tenantId: tenant(req),
      from,
      to: req.body?.to || '+12145550100',
      callSid,
      direction: 'inbound',
      purpose: 'inbound_receptionist',
    });
    createLiveSession({
      tenantId: tenant(req),
      callSid,
      from,
      to: req.body?.to || '+12145550100',
      direction: 'inbound',
      purpose: 'inbound_receptionist',
      customerId: result.customer.id,
      leadId: result.lead.id,
      conversationId: result.conversation.id,
      callRecordId: result.callRecord.id,
    });
    const turn = await handleGatherTurn({
      tenantId: tenant(req),
      callSid,
      from,
      to: req.body?.to || '+12145550100',
      speech: text,
      direction: 'inbound',
      purpose: 'inbound_receptionist',
    });
    res.json({
      call_sid: callSid,
      reply: turn.reply,
      escalate: turn.escalate,
      transfer_to: turn.transferTo || null,
      lead_id: result.lead.id,
      customer_id: result.customer.id,
      lead_intent: turn.lead?.lead_intent,
      lead_temperature: turn.lead?.lead_temperature,
      lead_score: turn.lead?.intent_score,
      simulated: true,
    });
  } catch (error) { next(error); }
});

router.post('/voice/outbound', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const to = String(req.body?.to || '').trim();
    const purpose = String(req.body?.purpose || 'requested_callback');
    const leadId = req.body?.lead_id || null;
    if (!to) return res.status(400).json({ error: 'to is required' });
    const result = await withTenant(tenant(req), async (c) => {
      const existing = await c.query(
        `SELECT * FROM customers WHERE tenant_id=$1 AND normalized_phone=$2 LIMIT 1`,
        [tenant(req), to.replace(/[^0-9+]/g, '')],
      );
      const customer = await findOrCreateCustomer(c, tenant(req), {
        phone: to,
        channel: 'voice',
        consent: {
          voice: true,
          callback_requested_at: new Date().toISOString(),
          marketing: existing.rows[0]?.consent_state?.marketing === true,
        },
      });
      let lead = leadId
        ? (await c.query('SELECT * FROM leads WHERE tenant_id=$1 AND id=$2', [tenant(req), leadId])).rows[0]
        : await findOrCreateOpenLead(c, tenant(req), customer.id, 'voice');
      const tenantRow = await c.query('SELECT timezone FROM tenants WHERE id=$1', [tenant(req)]);
      const dnc = await c.query(
        `SELECT 1 FROM dnc_numbers WHERE tenant_id=$1 AND normalized_phone=$2 LIMIT 1`,
        [tenant(req), customer.normalized_phone || to.replace(/[^0-9+]/g, '')],
      );
      try {
        assertCanPlaceOutbound({
          customer: { ...customer, consent_state: { ...(customer.consent_state || {}), voice: true, callback_requested_at: new Date().toISOString() } },
          purpose,
          timezone: tenantRow.rows[0]?.timezone || customer.timezone,
          onDnc: Boolean(dnc.rowCount),
        });
      } catch (error) {
        if (error.code === 'TCPA_HOURS') {
          const job = await enqueueOutboundCall({
            client: c,
            tenantId: tenant(req),
            customerId: customer.id,
            leadId: lead?.id,
            purpose,
            toPhone: to,
            scheduledAt: error.retryAt,
            consentEvidence: { source: 'dashboard', deferred: 'calling_hours' },
          });
          return { scheduled: true, job_id: job.id, retry_at: error.retryAt };
        }
        return { error: error.message, code: error.code };
      }
      const job = await enqueueOutboundCall({
        client: c,
        tenantId: tenant(req),
        customerId: customer.id,
        leadId: lead?.id,
        purpose,
        toPhone: to,
        consentEvidence: { source: 'dashboard', user_id: req.auth.userId },
      });
      const vault = await c.query("SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider='twilio'", [tenant(req)]);
      if (!vault.rows[0] && String(process.env.DEMO_MODE || '').toLowerCase() !== 'true') {
        return { error: 'twilio_not_configured', job_id: job.id };
      }
      const creds = vault.rows[0] ? JSON.parse(decrypt(vault.rows[0].encrypted_payload)) : {};
      const base = process.env.PUBLIC_BASE_URL || process.env.WEBHOOK_PUBLIC_URL;
      const sid = await placeTwilioCall({
        accountSid: creds.account_sid,
        authToken: creds.auth_token,
        from: creds.voice_from || creds.sms_from || creds.whatsapp_from,
        to,
        twimlUrl: base ? `${String(base).replace(/\/$/, '')}/webhooks/voice/twilio?tenant=${tenant(req)}&purpose=${purpose}` : undefined,
      });
      return { call_sid: sid, job_id: job.id, simulated: String(process.env.DEMO_MODE || '').toLowerCase() === 'true' };
    });
    if (result.error) return res.status(400).json(result);
    res.json(result);
  } catch (error) { next(error); }
});

router.patch('/followups/:id', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `UPDATE followup_sequences SET sequence_status=COALESCE($3, sequence_status), pause_reason=$4, updated_at=now()
         WHERE tenant_id=$1 AND id=$2 RETURNING *`,
        [tenant(req), req.params.id, req.body?.sequence_status || null, req.body?.pause_reason || null],
      );
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'Follow-up not found' });
    res.json({ sequence: row });
  } catch (error) { next(error); }
});

router.get('/reports', requireAuth, async (req, res, next) => {
  try {
    const data = await withTenant(tenant(req), async (c) => {
      const t = tenant(req);
      const metrics = await c.query(
        `SELECT jsonb_build_object(
           'total_leads', (SELECT count(*) FROM leads WHERE tenant_id=$1),
           'converted', (SELECT count(*) FROM leads WHERE tenant_id=$1 AND lead_status='converted'),
           'by_source', (SELECT COALESCE(jsonb_object_agg(source,n),'{}'::jsonb) FROM (SELECT source,count(*) n FROM leads WHERE tenant_id=$1 GROUP BY source) s),
           'categories', (SELECT COALESCE(jsonb_object_agg(COALESCE(intent_category,'PENDING'),n),'{}'::jsonb) FROM (SELECT intent_category,count(*) n FROM leads WHERE tenant_id=$1 GROUP BY intent_category) c),
           'appointments_booked', (SELECT count(*) FROM appointments WHERE tenant_id=$1 AND status IN ('confirmed','completed')),
           'followups_sent', (SELECT count(*) FROM followup_logs WHERE tenant_id=$1 AND status IN ('sent','delivered')),
           'ai_messages', (SELECT count(*) FROM messages WHERE tenant_id=$1 AND direction='outbound'),
           'human_takeovers', (SELECT count(*) FROM conversations WHERE tenant_id=$1 AND human_takeover)
         ) AS factual_metrics`,
        [t],
      );
      const agents = await c.query(
        `SELECT a.name, count(l.id) AS leads, count(l.id) FILTER (WHERE l.lead_status='converted') AS converted
         FROM agents a LEFT JOIN leads l ON l.assigned_agent_id=a.id
         WHERE a.tenant_id=$1 GROUP BY a.id, a.name ORDER BY leads DESC`,
        [t],
      );
      const saved = await c.query('SELECT * FROM ai_reports WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 10', [t]);
      return { factual_metrics: metrics.rows[0].factual_metrics, agent_performance: agents.rows, reports: saved.rows };
    });
    res.json(data);
  } catch (error) { next(error); }
});

router.get('/api-keys', requireAuth, requireRole('owner', 'admin'), async (req, res, next) => {
  try {
    const rows = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `SELECT id, name, key_prefix, scopes, status, expires_at, last_used_at, created_at
         FROM tenant_api_keys WHERE tenant_id=$1 ORDER BY created_at DESC`,
        [tenant(req)],
      );
      return result.rows;
    });
    res.json({ api_keys: rows });
  } catch (error) { next(error); }
});

router.post('/api-keys', requireAuth, requireRole('owner', 'admin'), async (req, res, next) => {
  try {
    const name = String(req.body?.name || 'Website ingest').trim();
    const raw = `rea_${crypto.randomBytes(18).toString('hex')}`;
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `INSERT INTO tenant_api_keys (tenant_id, name, key_prefix, key_hash, scopes, status)
         VALUES ($1,$2,$3,$4,'["webhook:ingest"]'::jsonb,'active') RETURNING id, name, key_prefix, status, created_at`,
        [tenant(req), name, raw.slice(0, 12), sha256(raw)],
      );
      return result.rows[0];
    });
    res.status(201).json({ api_key: { ...row, secret: raw } });
  } catch (error) { next(error); }
});

router.post('/api-keys/:id/revoke', requireAuth, requireRole('owner', 'admin'), async (req, res, next) => {
  try {
    const row = await withTenant(tenant(req), async (c) => {
      const result = await c.query(
        `UPDATE tenant_api_keys SET status='revoked' WHERE tenant_id=$1 AND id=$2 RETURNING id, status`,
        [tenant(req), req.params.id],
      );
      return result.rows[0];
    });
    if (!row) return res.status(404).json({ error: 'API key not found' });
    res.json({ api_key: row });
  } catch (error) { next(error); }
});

router.get('/integrations', requireAuth, async (req, res, next) => {
  try {
    const data = await withTenant(tenant(req), async (c) => {
      const integrations = await c.query(
        `SELECT id, provider, integration_type, external_account_id, configuration, status, updated_at
         FROM tenant_integrations WHERE tenant_id=$1`,
        [tenant(req)],
      );
      const vault = await c.query('SELECT provider, updated_at FROM credential_vault WHERE tenant_id=$1', [tenant(req)]);
      const health = await getCachedHealth({ client: c, tenantId: tenant(req), probe: false });
      return { integrations: integrations.rows, configured: vault.rows.map((r) => r.provider), health };
    });
    res.json(data);
  } catch (error) { next(error); }
});

router.post('/integrations/health', requireAuth, requireRole('owner', 'admin'), async (req, res, next) => {
  try {
    const probe = req.body?.probe !== false;
    const health = await withTenant(tenant(req), async (c) => {
      clearHealthCache(tenant(req));
      return getCachedHealth({ client: c, tenantId: tenant(req), probe, force: true });
    });
    res.json({
      health,
      note: probe
        ? 'Authentication probes ran. AUTHENTICATION VERIFIED is not OPERATIONAL.'
        : 'Presence only. Credentials are CONFIGURED until Verify authentication is used.',
    });
  } catch (error) { next(error); }
});

router.put('/integrations/:provider', requireAuth, requireRole('owner', 'admin'), async (req, res, next) => {
  try {
    const provider = String(req.params.provider);
    const allowed = ['gemini', 'twilio', 'whatsapp', 'google_calendar', 'deepgram', 'elevenlabs', 'retell', 'vapi', 'gmail', 'smtp'];
    if (!allowed.includes(provider)) return res.status(400).json({ error: 'Unsupported provider' });
    const payload = req.body || {};
    const typeMap = {
      gemini: 'llm',
      twilio: 'messaging',
      whatsapp: 'messaging',
      google_calendar: 'calendar',
      deepgram: 'voice',
      elevenlabs: 'voice',
      retell: 'voice',
      vapi: 'voice',
      gmail: 'email',
      smtp: 'email',
    };
    const publicConfig = {
      model: payload.model,
      fallback_model: payload.fallback_model,
      phone_number_id: payload.phone_number_id ? 'configured' : undefined,
      whatsapp_from: payload.whatsapp_from,
      graph_version: payload.graph_version,
      calendar_id: payload.calendar_id,
    };
    await withTenant(tenant(req), async (c) => {
      await c.query(
        `INSERT INTO credential_vault (tenant_id, provider, encrypted_payload, updated_at)
         VALUES ($1,$2,$3,now())
         ON CONFLICT (tenant_id, provider) DO UPDATE SET encrypted_payload=EXCLUDED.encrypted_payload, updated_at=now()`,
        [tenant(req), provider, encrypt(JSON.stringify(payload))],
      );
      const integrationType = typeMap[provider] || 'other';
      const accountId = payload.phone_number_id || payload.whatsapp_from || payload.account_sid || payload.calendar_id || null;
      const existing = await c.query(
        `SELECT id FROM tenant_integrations WHERE tenant_id=$1 AND provider=$2 AND integration_type=$3 LIMIT 1`,
        [tenant(req), provider, integrationType],
      );
      if (existing.rows[0]) {
        await c.query(
          `UPDATE tenant_integrations
           SET external_account_id=$3, configuration=$4::jsonb, status='active', updated_at=now()
           WHERE tenant_id=$1 AND id=$2`,
          [tenant(req), existing.rows[0].id, accountId, JSON.stringify(publicConfig)],
        );
      } else {
        await c.query(
          `INSERT INTO tenant_integrations (tenant_id, provider, integration_type, external_account_id, configuration, status)
           VALUES ($1,$2,$3,$4,$5::jsonb,'active')`,
          [tenant(req), provider, integrationType, accountId, JSON.stringify(publicConfig)],
        );
      }
      clearHealthCache(tenant(req));
    });
    res.json({ ok: true, provider });
  } catch (error) { next(error); }
});

router.post('/integrations/gemini/discover', requireAuth, requireRole('owner', 'admin'), async (req, res, next) => {
  try {
    const bodyKey = String(req.body?.api_key || '').trim();
    const data = await withTenant(tenant(req), async (c) => {
      const vault = await c.query(
        "SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider='gemini'",
        [tenant(req)],
      );
      let vaultKey = '';
      if (vault.rows[0]) {
        try { vaultKey = JSON.parse(decrypt(vault.rows[0].encrypted_payload)).api_key || ''; } catch { vaultKey = ''; }
      }
      return vaultKey;
    });
    const apiKey = bodyKey || data || process.env.GEMINI_API_KEY || process.env.USER_LLM_API_KEY;
    if (!apiKey) return res.status(400).json({ error: 'Gemini API key is not configured', code: 'GEMINI_NOT_CONFIGURED' });
    const probe = req.body?.probe !== false;
    const summary = await discoverAccessibleModels({ apiKey, probe });
    res.json({
      discovered_at: summary.discovered_at,
      flash_candidates: summary.flash_candidates,
      selected: summary.selected,
      fallback: summary.fallback,
      probes: summary.probes,
      limitations: summary.limitations,
      note: 'Live Models API results for this key only. Do not guess IDs. Auth and quota failures are not retried.',
    });
  } catch (error) {
    if (error.code === 'GEMINI_AUTH' || error.code === 'GEMINI_NOT_CONFIGURED') {
      return res.status(error.status || 401).json({ error: error.message, code: error.code });
    }
    next(error);
  }
});

router.post('/qualify/:leadId', requireAuth, requireRole('owner', 'admin', 'manager', 'agent'), async (req, res, next) => {
  try {
    const data = await withTenant(tenant(req), async (c) => {
      const lead = await c.query('SELECT * FROM leads WHERE tenant_id=$1 AND id=$2', [tenant(req), req.params.leadId]);
      if (!lead.rows[0]) return null;
      const gemini = await c.query("SELECT encrypted_payload FROM credential_vault WHERE tenant_id=$1 AND provider='gemini'", [tenant(req)]);
      let apiKey;
      let model;
      let fallbackModel;
      if (gemini.rows[0]) {
        const creds = JSON.parse(decrypt(gemini.rows[0].encrypted_payload));
        apiKey = creds.api_key;
        model = creds.model;
        fallbackModel = creds.fallback_model;
      }
      const { merged, scored, failed, errorMessage } = await extractAndScore({
        transcript: req.body?.transcript || JSON.stringify(lead.rows[0]),
        existingFacts: lead.rows[0],
        apiKey: apiKey || process.env.GEMINI_API_KEY || process.env.USER_LLM_API_KEY,
        model,
        fallbackModel: fallbackModel || process.env.GEMINI_FALLBACK_MODEL,
      });
      const saved = await persistQualification(
        c, tenant(req), req.params.leadId, scored, merged,
        failed ? 'pending_retry' : 'completed', errorMessage, 'manual_requalify',
      );
      return saved;
    });
    if (!data) return res.status(404).json({ error: 'Lead not found' });
    res.json({ lead: data });
  } catch (error) { next(error); }
});

module.exports = { router };
