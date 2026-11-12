'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { withTenant, query } = require('../db');
const { extractAndScore, persistQualification, scheduleFollowup, assignEligibleAgent } = require('../services/qualification');
const { sendTwilio, sendMeta, verifyTwilioSignature, twilioRequestUrl, verifyMetaSignature, twimlSay, twimlGather, twimlDial, twimlHangup, twimlStream, xmlEscape, mapMetaDeliveryStatus } = require('../services/messaging');
const { greetingFor, persistCallContext, handleGatherTurn, streamUrl, publicBaseUrl, getLiveSession, createLiveSession, finalizeCall, pickTransferTarget } = require('../services/voice/session');
const { enqueueOutboundCall } = require('../services/voice/outbound');
const { loadVault } = require('../services/credentials');
const { runConversationTurn } = require('../services/conversation');
const { findOrCreateCustomer, findOrCreateOpenLead, findOrCreateConversation, normalizePhone } = require('../services/identity');
const { normalizeIntent } = require('../scoring');
const { normalizeMessagingEvents } = require('../services/metaWebhook');

const router = express.Router();

async function loadAgency(client, tenantId) {
  const { rows } = await client.query('SELECT * FROM tenants WHERE id=$1', [tenantId]);
  return rows[0] || {};
}

async function recordWebhook(client, tenantId, provider, eventId, eventType, payload) {
  const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const { rows } = await client.query(
    `INSERT INTO webhook_events (tenant_id, provider, external_event_id, event_type, processing_status, payload_hash, payload_reference)
     VALUES ($1,$2,$3,$4,'processing',$5,'{}'::jsonb)
     ON CONFLICT (tenant_id, provider, external_event_id)
     DO UPDATE SET processing_status='duplicate'
     RETURNING id, processing_status`,
    [tenantId, provider, String(eventId), eventType, hash],
  );
  return rows[0];
}

async function resolveTenantFromApiKey(apiKey) {
  if (!apiKey) return null;
  const hash = crypto.createHash('sha256').update(String(apiKey)).digest('hex');
  const { rows } = await query(
    `SELECT tenant_id FROM tenant_api_keys
     WHERE key_hash=$1 AND status='active' AND (expires_at IS NULL OR expires_at>now()) LIMIT 1`,
    [hash],
  );
  if (rows[0]) {
    await query(`UPDATE tenant_api_keys SET last_used_at=now() WHERE key_hash=$1`, [hash]);
  }
  return rows[0]?.tenant_id || null;
}

async function resolveTenantFromProvider(provider, accountId) {
  if (!accountId) return null;
  const { rows } = await query(
    `SELECT tenant_id FROM tenant_integrations
     WHERE provider IN ($1, CASE WHEN $1='meta' THEN 'whatsapp' WHEN $1='whatsapp' THEN 'meta' ELSE $1 END)
       AND status IN ('active','pending')
       AND external_account_id=$2
     LIMIT 1`,
    [provider, accountId],
  );
  return rows[0]?.tenant_id || null;
}

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

function requireWebhookSignatures() {
  return String(process.env.REQUIRE_WEBHOOK_SIGNATURES || '').toLowerCase() === 'true';
}

function formParams(req) {
  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    const params = {};
    for (const [key, value] of Object.entries(req.body)) {
      if (value == null || typeof value === 'object') continue;
      params[key] = String(value);
    }
    return params;
  }
  return {};
}

function twilioSignatureOk(req, customToken) {
  const signature = req.headers['x-twilio-signature'];
  const token = customToken || process.env.TWILIO_AUTH_TOKEN;
  return verifyTwilioSignature({
    authToken: token,
    url: twilioRequestUrl(req),
    params: formParams(req),
    signature,
  });
}

function rejectUnsignedTwilio(req, res, customToken) {
  if (!requireWebhookSignatures() || demoModeEnabled()) return false;
  if (twilioSignatureOk(req, customToken)) return false;
  if (res.headersSent) return true;
  res.type('text/xml').status(401).send(twimlHangup('Unauthorized.'));
  return true;
}

function demoTenantFallback() {
  if (String(process.env.NODE_ENV || '').toLowerCase() === 'production') return null;
  if (demoModeEnabled()) return process.env.DEFAULT_TENANT_ID || null;
  return null;
}

router.get('/messaging', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  const { timingSafeEqualString } = require('../http');
  if (mode === 'subscribe' && token && timingSafeEqualString(token, process.env.WHATSAPP_VERIFY_TOKEN || '')) {
    return res.status(200).send(challenge);
  }
  return res.status(403).send('Forbidden');
});

router.post('/website', async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!body.full_name || String(body.full_name).trim().length < 2) {
      return res.status(400).json({ error: 'full_name is required' });
    }
    if (!body.email && !body.phone) return res.status(400).json({ error: 'email or phone is required' });
    const apiKey = req.headers['x-tenant-api-key'] || body.api_key;
    const tenantId = await resolveTenantFromApiKey(apiKey);
    if (!tenantId) return res.status(401).json({ error: 'Unauthorized: invalid or missing API key' });
    const result = await withTenant(tenantId, async (c) => {
      const event = await recordWebhook(c, tenantId, 'website', body.event_id || crypto.randomUUID(), 'website_lead', body);
      if (event.processing_status === 'duplicate') return { duplicate: true, lead_id: null };
      const found = await findOrCreateCustomer(c, tenantId, {
        fullName: body.full_name,
        email: body.email,
        phone: body.phone,
        channel: 'website',
        consent: body.consent,
      });
      const intent = normalizeIntent(body.lead_intent || body.intent);
      const leadRow = await findOrCreateOpenLead(c, tenantId, found.id, 'website', { lead_intent: intent });
      await c.query(
        `UPDATE leads SET
           buying_intent=COALESCE($3, buying_intent),
           lead_intent=COALESCE($4, lead_intent),
           budget_min=COALESCE($5, budget_min), budget_max=COALESCE($6, budget_max),
           preferred_location=COALESCE($7, preferred_location), property_type=COALESCE($8, property_type),
           bedrooms=COALESCE($9, bedrooms), bathrooms=COALESCE($10, bathrooms),
           purchase_timeline=COALESCE($11, purchase_timeline)
         WHERE tenant_id=$1 AND id=$2`,
        [tenantId, leadRow.id, body.intent || null, intent === 'UNKNOWN' ? null : intent, body.budget_min || null, body.budget_max || null, body.preferred_location || null, body.property_type || null, body.bedrooms || null, body.bathrooms || null, body.purchase_timeline || null],
      );
      const conversation = await findOrCreateConversation(c, tenantId, {
        customerId: found.id, leadId: leadRow.id, channel: 'website',
      });
      if (body.message) {
        await c.query(
          `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
           VALUES ($1,$2,'inbound','website',$3,'received')`,
          [tenantId, conversation.id, body.message],
        );
      }
      await c.query(
        `INSERT INTO audit_logs (tenant_id, actor_type, action, entity_type, entity_id, details)
         VALUES ($1,'provider','website_lead_captured','lead',$2,'{}'::jsonb)`,
        [tenantId, leadRow.id],
      );
      const gemini = await loadVault(c, tenantId, 'gemini');
      const facts = {
        lead_intent: intent,
        buying_intent: body.intent || null,
        timeline: body.purchase_timeline || null,
        budget_min: body.budget_min || null,
        budget_max: body.budget_max || null,
        preferred_location: body.preferred_location || null,
        property_type: body.property_type || null,
        bedrooms: body.bedrooms || null,
        bathrooms: body.bathrooms || null,
      };
      const transcript = body.message || body.notes || JSON.stringify(facts);
      const { merged, scored, failed, errorMessage } = await extractAndScore({
        transcript,
        existingFacts: facts,
        apiKey: gemini.api_key || process.env.GEMINI_API_KEY || process.env.USER_LLM_API_KEY,
        model: gemini.model,
        fallbackModel: gemini.fallback_model || process.env.GEMINI_FALLBACK_MODEL,
      });
      const saved = await persistQualification(c, tenantId, leadRow.id, scored, merged, failed ? 'pending_retry' : 'completed', errorMessage);
      if (failed) {
        await c.query(
          `UPDATE leads SET qualification_error=$3, qualification_next_retry_at=now()+interval '10 minutes' WHERE tenant_id=$1 AND id=$2`,
          [tenantId, leadRow.id, errorMessage],
        );
      }
      if (['HOT', 'MEDIUM'].includes(saved.lead_temperature || saved.intent_category)) {
        await assignEligibleAgent(c, tenantId, saved.id, saved.preferred_location, saved.property_type, saved.lead_intent);
      }
      await scheduleFollowup(c, tenantId, saved, 'email');
      await c.query(`UPDATE webhook_events SET processing_status='processed', processed_at=now() WHERE id=$1`, [event.id]);
      return {
        duplicate: false,
        lead_id: saved.id,
        customer_id: found.id,
        conversation_id: conversation.id,
        intent_category: saved.lead_temperature || saved.intent_category,
        lead_intent: saved.lead_intent,
        lead_temperature: saved.lead_temperature,
        lead_score: saved.intent_score,
      };
    });
    res.json({ accepted: true, ...result });
  } catch (error) { next(error); }
});

router.post('/website/chat', async (req, res, next) => {
  try {
    const body = req.body || {};
    const apiKey = req.headers['x-tenant-api-key'] || body.api_key;
    const tenantId = await resolveTenantFromApiKey(apiKey);
    if (!tenantId) return res.status(401).json({ error: 'Unauthorized: invalid or missing API key' });
    const text = String(body.message || '').trim();
    if (!text) return res.status(400).json({ error: 'message is required' });
    const sessionId = body.session_id || body.sessionId || crypto.randomUUID();
    const result = await withTenant(tenantId, async (c) => {
      const found = await findOrCreateCustomer(c, tenantId, {
        fullName: body.full_name || body.name,
        email: body.email,
        phone: body.phone,
        channel: 'website',
        sessionId,
        metadata: { session_id: sessionId },
      });
      const lead = await findOrCreateOpenLead(c, tenantId, found.id, 'website');
      const conversation = await findOrCreateConversation(c, tenantId, {
        customerId: found.id, leadId: lead.id, channel: 'website', externalId: sessionId,
      });
      await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
         VALUES ($1,$2,'inbound','website',$3,'received')`,
        [tenantId, conversation.id, text],
      );
      if (conversation.human_takeover) {
        return { conversation_id: conversation.id, human_takeover: true, reply: null, lead_id: lead.id, session_id: sessionId, customer_id: found.id };
      }
      const agency = await loadAgency(c, tenantId);
      const gemini = await loadVault(c, tenantId, 'gemini');
      const calendar = await loadVault(c, tenantId, 'google_calendar');
      const hist = await c.query(
        `SELECT direction, message_content AS text, created_at AS at FROM messages
         WHERE tenant_id=$1 AND conversation_id=$2 ORDER BY created_at DESC LIMIT 20`,
        [tenantId, conversation.id],
      );
      const leadProfile = await c.query('SELECT * FROM leads WHERE id=$1', [lead.id]);
      const turn = await runConversationTurn({
        client: c,
        tenantId,
        agency,
        lead: leadProfile.rows[0],
        conversation,
        customer: found,
        channel: 'website',
        text,
        history: hist.rows.slice().reverse(),
        geminiCreds: { api_key: gemini.api_key || process.env.GEMINI_API_KEY || process.env.USER_LLM_API_KEY, model: gemini.model || process.env.GEMINI_MODEL, fallback_model: gemini.fallback_model || process.env.GEMINI_FALLBACK_MODEL },
        calendarCreds: calendar,
      });
      await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
         VALUES ($1,$2,'outbound','website',$3,'sent')`,
        [tenantId, conversation.id, turn.reply],
      );
      await c.query(
        `UPDATE conversations SET last_message_at=now(), updated_at=now() WHERE id=$1`,
        [conversation.id],
      );
      return {
        conversation_id: conversation.id,
        lead_id: turn.lead?.id || lead.id,
        customer_id: found.id,
        session_id: sessionId,
        reply: turn.reply,
        escalate: turn.escalate,
        lead_intent: turn.lead?.lead_intent || turn.facts?.lead_intent,
        lead_temperature: turn.lead?.lead_temperature,
        lead_score: turn.lead?.intent_score,
        facts: turn.facts,
      };
    });
    res.json({ accepted: true, ...result });
  } catch (error) { next(error); }
});

function voiceTenantHints(req) {
  return req.query.tenant || req.body?.tenantId || req.headers['x-tenant-id'] || null;
}

function uuidLike(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

async function tenantExists(tenantId) {
  if (!uuidLike(tenantId)) return null;
  const { rows } = await query('SELECT id FROM tenants WHERE id=$1 AND status IN (\'active\',\'trial\') LIMIT 1', [tenantId]);
  return rows[0]?.id || null;
}

async function resolveVoiceTenant(req, to) {
  let tenantId = await resolveTenantFromProvider('twilio', to);
  if (!tenantId && req.headers['x-tenant-api-key']) {
    tenantId = await resolveTenantFromApiKey(req.headers['x-tenant-api-key']);
  }
  const signed = twilioSignatureOk(req);
  const production = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
  if (!tenantId && voiceTenantHints(req) && (signed || (!production && !requireWebhookSignatures()))) {
    tenantId = await tenantExists(voiceTenantHints(req));
  }
  if (!tenantId) tenantId = demoTenantFallback();
  return tenantId;
}

function gatherAction(req, extra = '') {
  const base = publicBaseUrl(req);
  return `${base}/webhooks/voice/twilio/gather${extra}`;
}

router.all('/voice/twilio', async (req, res, next) => {
  try {
    const body = req.body || {};
    const from = body.From || body.from;
    const to = body.To || body.to;
    const callSid = body.CallSid || body.call_sid;
    const direction = (req.query.purpose && req.query.purpose !== 'inbound_receptionist') ? 'outbound' : (String(body.Direction || '').toLowerCase() === 'outbound' ? 'outbound' : 'inbound');
    const purpose = req.query.purpose || (direction === 'outbound' ? 'requested_callback' : 'inbound_receptionist');
    const tenantId = await resolveVoiceTenant(req, to);
    if (!tenantId) {
      res.type('text/xml').status(401).send(twimlHangup('This number is not configured.'));
      return;
    }
    let vaultToken = null;
    await withTenant(tenantId, async (c) => {
      const vault = await loadVault(c, tenantId, 'twilio');
      vaultToken = vault?.auth_token;
    }).catch(() => {});
    if (rejectUnsignedTwilio(req, res, vaultToken)) return;
    const greeting = await greetingFor(tenantId, callSid);
    if (from || callSid) {
      const ctx = await persistCallContext({
        tenantId, from, to, callSid: callSid || `inbound_${Date.now()}`, direction, purpose,
      });
      createLiveSession({
        tenantId,
        callSid: String(callSid || ctx.callRecord.provider_call_id),
        from,
        to,
        direction,
        purpose,
        customerId: ctx.customer.id,
        leadId: ctx.lead.id,
        conversationId: ctx.conversation.id,
        callRecordId: ctx.callRecord.id,
      });
    }
    const publicUrl = publicBaseUrl(req);
    const useMediaStreams = String(process.env.VOICE_MEDIA_STREAMS || '').toLowerCase() === 'true'
      || /^https:\/\//i.test(process.env.PUBLIC_BASE_URL || process.env.WEBHOOK_PUBLIC_URL || '');
    if (useMediaStreams && publicUrl) {
      res.type('text/xml').send(twimlStream({
        streamUrl: streamUrl(req, tenantId),
        greeting: null,
        parameters: {
          tenantId,
          callSid: String(callSid || ''),
          from: String(from || ''),
          to: String(to || ''),
          direction,
          purpose,
        },
      }));
      return;
    }
    res.type('text/xml').send(twimlGather({
      prompt: greeting,
      action: gatherAction(req, `?tenant=${encodeURIComponent(tenantId)}`),
    }));
  } catch (error) { next(error); }
});

router.post('/voice/twilio/gather', async (req, res, next) => {
  try {
    const body = req.body || {};
    const from = body.From || body.from;
    const to = body.To || body.to;
    const callSid = body.CallSid || body.call_sid;
    const speech = body.SpeechResult || body.UnstableSpeechResult || '';
    const digits = body.Digits || '';
    const tenantId = await resolveVoiceTenant(req, to);
    if (!tenantId) {
      res.type('text/xml').status(401).send(twimlHangup('This number is not configured.'));
      return;
    }
    let vaultToken = null;
    await withTenant(tenantId, async (c) => {
      const vault = await loadVault(c, tenantId, 'twilio');
      vaultToken = vault?.auth_token;
    }).catch(() => {});
    if (rejectUnsignedTwilio(req, res, vaultToken)) return;
    const turn = await handleGatherTurn({
      tenantId,
      callSid: String(callSid || `gather_${Date.now()}`),
      from,
      to,
      speech,
      digits,
      direction: 'inbound',
      purpose: req.query.purpose || 'inbound_receptionist',
    });
    const action = gatherAction(req, `?tenant=${encodeURIComponent(tenantId)}`);
    if (turn.transferTo) {
      const dialAction = `${publicBaseUrl(req)}/webhooks/voice/twilio/transfer?tenant=${encodeURIComponent(tenantId)}&callSid=${encodeURIComponent(callSid || '')}`;
      res.type('text/xml').send(
        `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna">${xmlEscape(turn.reply)}</Say><Dial timeout="20" action="${xmlEscape(dialAction)}"><Number>${xmlEscape(turn.transferTo)}</Number></Dial></Response>`,
      );
      return;
    }
    if (turn.hangup) {
      res.type('text/xml').send(twimlHangup(turn.reply));
      return;
    }
    res.type('text/xml').send(twimlGather({ prompt: turn.reply, action }));
  } catch (error) { next(error); }
});

router.post('/voice/twilio/transfer', async (req, res, next) => {
  try {
    const body = req.body || {};
    const dialStatus = String(body.DialCallStatus || body.CallStatus || '').toLowerCase();
    const callSid = body.CallSid || req.query.callSid;
    const tenantId = await resolveVoiceTenant(req, body.To);
    let vaultToken = null;
    if (tenantId) {
      await withTenant(tenantId, async (c) => {
        const vault = await loadVault(c, tenantId, 'twilio');
        vaultToken = vault?.auth_token;
      }).catch(() => {});
    }
    if (rejectUnsignedTwilio(req, res, vaultToken)) return;
    const live = getLiveSession(callSid);
    if (dialStatus === 'completed' || dialStatus === 'answered') {
      if (live) await finalizeCall(live, { status: 'transferred', outcome: 'transferred' });
      res.type('text/xml').send(twimlHangup('Thank you. Goodbye.'));
      return;
    }
    if (tenantId && live) {
      await withTenant(tenantId, async (c) => {
        await enqueueOutboundCall({
          client: c,
          tenantId,
          customerId: live.customerId,
          leadId: live.leadId,
          purpose: 'requested_callback',
          toPhone: live.from,
          consentEvidence: { source: 'unanswered_transfer' },
        }).catch(() => null);
        await c.query(
          `INSERT INTO audit_logs (tenant_id, actor_type, action, entity_type, entity_id, details)
           VALUES ($1,'system','callback_offered','lead',$2,'{"reason":"transfer_unavailable"}'::jsonb)`,
          [tenantId, live.leadId],
        );
      });
      await finalizeCall(live, { status: 'completed', outcome: 'callback_scheduled' });
    }
    res.type('text/xml').send(twimlHangup('I could not reach an agent. A licensed specialist will call you back shortly. Goodbye.'));
  } catch (error) { next(error); }
});

router.post('/voice/twilio/status', async (req, res, next) => {
  try {
    const body = req.body || {};
    const to = body.To || body.to;
    const tenantId = await resolveVoiceTenant(req, to);
    let vaultToken = null;
    if (tenantId) {
      await withTenant(tenantId, async (c) => {
        const vault = await loadVault(c, tenantId, 'twilio');
        vaultToken = vault?.auth_token;
      }).catch(() => {});
    }
    if (rejectUnsignedTwilio(req, res, vaultToken)) return;
    const callSid = body.CallSid || body.call_sid;
    const status = String(body.CallStatus || body.CallStatus || '').toLowerCase();
    const live = callSid ? getLiveSession(callSid) : null;
    if (live && ['completed', 'busy', 'no-answer', 'failed', 'canceled'].includes(status)) {
      const outcome = status === 'no-answer' ? 'no_answer' : status === 'busy' ? 'busy' : status === 'failed' ? 'failed' : 'completed';
      await finalizeCall(live, { status: outcome === 'completed' ? 'completed' : outcome, outcome });
    }
    res.json({ ok: true });
  } catch (error) { next(error); }
});

router.post('/voice', async (req, res, next) => {
  try {
    const body = req.body || {};
    const provider = body.provider || 'retell';
    const call = body.call || body.call_data || body.data || {};
    const accountId = body.provider_account_id || call.agent_id || call.phone_number_id;
    let tenantId = await resolveTenantFromProvider(provider, accountId);
    if (!tenantId && req.headers['x-tenant-api-key']) {
      tenantId = await resolveTenantFromApiKey(req.headers['x-tenant-api-key']);
    }
    if (!tenantId) tenantId = demoTenantFallback();
    if (!tenantId) return res.status(401).json({ error: 'Unknown voice provider account' });
    const result = await withTenant(tenantId, async (c) => {
      const eventId = body.event_id || body.id || call.id || crypto.randomUUID();
      const event = await recordWebhook(c, tenantId, provider, eventId, body.event_type || 'call_completed', body);
      if (event.processing_status === 'duplicate') return { duplicate: true };
      const record = await c.query(
        `INSERT INTO call_records (tenant_id, provider, provider_call_id, call_status, duration, transcript, summary, extracted_data, recording_reference)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)
         ON CONFLICT (tenant_id, provider, provider_call_id)
         DO UPDATE SET call_status=EXCLUDED.call_status, duration=EXCLUDED.duration, transcript=EXCLUDED.transcript, summary=EXCLUDED.summary, updated_at=now()
         RETURNING *`,
        [tenantId, provider, call.provider_call_id || call.id, call.status || 'completed', call.duration_seconds ?? call.duration ?? null, call.transcript || null, call.summary || null, JSON.stringify(call.raw_extracted_data || {}), call.recording_reference || null],
      );
      const fromPhone = normalizePhone(call.from_phone || call.from);
      let customerId = null;
      let leadId = null;
      let turn = null;
      if (fromPhone || call.transcript) {
        const found = await findOrCreateCustomer(c, tenantId, {
          fullName: call.caller_name,
          phone: fromPhone,
          channel: 'voice',
        });
        customerId = found.id;
        const lead = await findOrCreateOpenLead(c, tenantId, customerId, 'voice');
        leadId = lead.id;
        const conversation = await findOrCreateConversation(c, tenantId, {
          customerId, leadId, channel: 'voice', externalId: String(call.provider_call_id || call.id || eventId),
        });
        await c.query('UPDATE call_records SET customer_id=$3, lead_id=$4 WHERE tenant_id=$1 AND id=$2', [tenantId, record.rows[0].id, customerId, leadId]);
        const transcript = call.transcript || call.summary || '';
        if (transcript) {
          await c.query(
            `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
             VALUES ($1,$2,'inbound','voice',$3,'received')`,
            [tenantId, conversation.id, transcript],
          );
          const agency = await loadAgency(c, tenantId);
          const gemini = await loadVault(c, tenantId, 'gemini');
          const calendar = await loadVault(c, tenantId, 'google_calendar');
          const leadProfile = await c.query('SELECT * FROM leads WHERE id=$1', [leadId]);
          turn = await runConversationTurn({
            client: c,
            tenantId,
            agency,
            lead: leadProfile.rows[0],
            conversation,
            customer: found,
            channel: 'voice',
            text: transcript,
            history: [],
            geminiCreds: { api_key: gemini.api_key || process.env.GEMINI_API_KEY || process.env.USER_LLM_API_KEY, model: gemini.model || process.env.GEMINI_MODEL, fallback_model: gemini.fallback_model || process.env.GEMINI_FALLBACK_MODEL },
            calendarCreds: calendar,
          });
          await c.query(
            `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
             VALUES ($1,$2,'outbound','voice',$3,'sent')`,
            [tenantId, conversation.id, turn.reply],
          );
        }
      }
      await c.query(`UPDATE webhook_events SET processing_status='processed', processed_at=now() WHERE id=$1`, [event.id]);
      return {
        duplicate: false,
        call_record_id: record.rows[0].id,
        lead_id: leadId,
        customer_id: customerId,
        reply: turn?.reply || null,
        lead_intent: turn?.lead?.lead_intent,
        lead_temperature: turn?.lead?.lead_temperature,
      };
    });
    res.json({ accepted: true, ...result });
  } catch (error) { next(error); }
});

router.post('/messaging', async (req, res, next) => {
  try {
    const body = req.body || {};
    const events = normalizeMessagingEvents(body);
    if (!events.length) return res.status(400).json({ error: 'Unsupported messaging payload' });

    if (requireWebhookSignatures() && !demoModeEnabled()) {
      const twilioSig = req.headers['x-twilio-signature'];
      const metaSig = req.headers['x-hub-signature-256'];
      if (twilioSig) {
        let tenantId = null;
        for (const ev of events) {
          const to = normalizePhone(ev.message?.to);
          const hint = ev.provider_account_id || body.provider_account_id;
          tenantId = await resolveTenantFromProvider('twilio', hint)
            || (to ? await resolveTenantFromProvider('twilio', to) : null);
          if (tenantId) break;
        }
        let vaultToken = null;
        if (tenantId) {
          await withTenant(tenantId, async (c) => {
            const vault = await loadVault(c, tenantId, 'twilio');
            vaultToken = vault?.auth_token;
          }).catch(() => {});
        }
        if (!twilioSignatureOk(req, vaultToken)) {
          return res.status(401).json({ error: 'Invalid Twilio signature' });
        }
      } else if (metaSig) {
        let tenantId = null;
        for (const ev of events) {
          const to = normalizePhone(ev.message?.to);
          const hint = ev.provider_account_id || body.provider_account_id;
          tenantId = await resolveTenantFromProvider('whatsapp', hint)
            || (to ? await resolveTenantFromProvider('whatsapp', to) : null);
          if (tenantId) break;
        }
        let secret = process.env.META_APP_SECRET;
        if (tenantId) {
          await withTenant(tenantId, async (c) => {
            const vault = await loadVault(c, tenantId, 'whatsapp');
            if (vault?.app_secret) secret = vault.app_secret;
          }).catch(() => {});
        }
        const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(body);
        if (!verifyMetaSignature({ appSecret: secret, payload: raw, signature: metaSig })) {
          return res.status(401).json({ error: 'Invalid Meta signature' });
        }
      } else {
        return res.status(401).json({ error: 'Missing webhook signature' });
      }
    }
    const results = [];
    for (const normalized of events) {
      const provider = normalized.provider === 'whatsapp' ? 'twilio' : normalized.provider;
      const channel = normalized.message?.channel || 'sms';
      const from = normalizePhone(normalized.message?.from);
      const to = normalizePhone(normalized.message?.to);
      const text = String(normalized.message?.body || '');
      const optOut = normalized.event_type === 'opt_out';
      const eventId = normalized.event_id || body.event_id || body.MessageSid || crypto.randomUUID();
      const accountHint = normalized.provider_account_id || body.provider_account_id;
      let tenantId = await resolveTenantFromProvider(provider === 'meta' ? 'whatsapp' : provider, accountHint);
      if (!tenantId && provider === 'meta' && to) {
        tenantId = await resolveTenantFromProvider('whatsapp', to);
      }
      if (!tenantId && req.headers['x-tenant-api-key']) {
        tenantId = await resolveTenantFromApiKey(req.headers['x-tenant-api-key']);
      }
      if (!tenantId) tenantId = demoTenantFallback();
      if (!tenantId) {
        results.push({ accepted: false, error: 'Unknown messaging account', event_id: eventId, event_type: normalized.event_type });
        continue;
      }
      if (normalized.event_type === 'unsupported') {
        results.push({ accepted: true, ignored: true, event_type: 'unsupported', event_id: eventId });
        continue;
      }
      if (normalized.event_type === 'delivery_status') {
        const statusId = String(normalized.provider_message_id || normalized.message?.external_message_id || eventId);
        const mapped = normalized.delivery_status || mapMetaDeliveryStatus(normalized.message?.delivery_status);
        const delivery = await withTenant(tenantId, async (c) => {
          const event = await recordWebhook(c, tenantId, provider, eventId, 'delivery_status', {
            id: statusId,
            status: mapped,
          });
          if (event.processing_status === 'duplicate') return { duplicate: true, delivery_status: mapped };
          await c.query(
            `UPDATE messages SET delivery_status=$3
             WHERE tenant_id=$1 AND external_message_id=$2 AND delivery_status <> 'opted_out'`,
            [tenantId, statusId, mapped],
          );
          await c.query(`UPDATE webhook_events SET processing_status='processed', processed_at=now() WHERE id=$1`, [event.id]);
          return { duplicate: false, delivery_status: mapped, provider_message_id: statusId };
        });
        results.push({ accepted: true, delivery: true, ...delivery });
        continue;
      }
      const result = await withTenant(tenantId, async (c) => {
      const event = await recordWebhook(c, tenantId, provider, eventId, optOut ? 'opt_out' : 'inbound_message', { from, to, channel, text });
      if (event.processing_status === 'duplicate') return { duplicate: true, opt_out_recorded: optOut };
      if (!from) return { duplicate: false, error: 'from_phone_required' };
      const customer = await findOrCreateCustomer(c, tenantId, {
        phone: from,
        channel,
        consent: optOut ? { [channel]: false, opted_out_at: new Date().toISOString() } : {},
      });
      const customerId = customer.id;
      if (optOut) {
        await c.query(
          `INSERT INTO consent_records (tenant_id, customer_id, channel, consent_type, status, source, evidence)
           VALUES ($1,$2,$3,'marketing','opted_out','inbound_keyword','{"keyword":"STOP"}'::jsonb)
           ON CONFLICT (tenant_id, customer_id, channel, consent_type)
           DO UPDATE SET status='opted_out', recorded_at=now()`,
          [tenantId, customerId, channel],
        );
        await c.query(
          `UPDATE customers SET consent_state = consent_state || jsonb_build_object($3::text, false, 'opted_out_at', now()), updated_at=now()
           WHERE tenant_id=$1 AND id=$2`,
          [tenantId, customerId, channel],
        );
        await c.query(
          `UPDATE leads SET lead_status='opted_out', updated_at=now() WHERE tenant_id=$1 AND customer_id=$2 AND lead_status NOT IN ('converted','archived')`,
          [tenantId, customerId],
        );
        await c.query(
          `UPDATE followup_sequences SET sequence_status='cancelled', pause_reason='opt_out', updated_at=now()
           WHERE tenant_id=$1 AND lead_id IN (SELECT id FROM leads WHERE tenant_id=$1 AND customer_id=$2)`,
          [tenantId, customerId],
        );
        if (from) {
          await c.query(
            `INSERT INTO dnc_numbers (tenant_id, normalized_phone, source, reason)
             VALUES ($1,$2,'opt_out','STOP keyword')
             ON CONFLICT (tenant_id, normalized_phone) DO UPDATE SET source='opt_out', reason=EXCLUDED.reason`,
            [tenantId, from],
          );
          await c.query(
            `UPDATE customers SET consent_state = consent_state || '{"dnc":true}'::jsonb WHERE tenant_id=$1 AND id=$2`,
            [tenantId, customerId],
          );
        }
        await c.query(`UPDATE webhook_events SET processing_status='processed', processed_at=now() WHERE id=$1`, [event.id]);
        return { duplicate: false, opt_out_recorded: true };
      }
      const lead = await findOrCreateOpenLead(c, tenantId, customerId, channel === 'whatsapp' ? 'whatsapp' : 'sms');
      const conversation = await findOrCreateConversation(c, tenantId, {
        customerId, leadId: lead.id, channel,
      });
      await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, external_message_id, delivery_status)
         VALUES ($1,$2,'inbound',$3,$4,$5,'received')
         ON CONFLICT DO NOTHING`,
        [tenantId, conversation.id, channel, text, eventId],
      );
      await c.query(
        `UPDATE conversations SET last_message_at=now(), unread_count=unread_count+1, updated_at=now() WHERE id=$1`,
        [conversation.id],
      );
      if (conversation.human_takeover) {
        await c.query(`UPDATE webhook_events SET processing_status='processed', processed_at=now() WHERE id=$1`, [event.id]);
        return { duplicate: false, human_takeover: true, conversation_id: conversation.id };
      }
      const agency = await loadAgency(c, tenantId);
      const gemini = await loadVault(c, tenantId, 'gemini');
      const calendar = await loadVault(c, tenantId, 'google_calendar');
      const hist = await c.query(
        `SELECT direction, message_content AS text, created_at AS at FROM messages
         WHERE tenant_id=$1 AND conversation_id=$2 ORDER BY created_at DESC LIMIT 20`,
        [tenantId, conversation.id],
      );
      const leadProfile = await c.query('SELECT * FROM leads WHERE id=$1', [lead.id]);
      const turn = await runConversationTurn({
        client: c,
        tenantId,
        agency,
        lead: leadProfile.rows[0],
        conversation,
        customer,
        channel,
        text,
        history: hist.rows.slice().reverse(),
        geminiCreds: { api_key: gemini.api_key || process.env.GEMINI_API_KEY || process.env.USER_LLM_API_KEY, model: gemini.model || process.env.GEMINI_MODEL, fallback_model: gemini.fallback_model || process.env.GEMINI_FALLBACK_MODEL },
        calendarCreds: calendar,
      });
      let providerMessageId = null;
      try {
        if (provider === 'twilio') {
          const twilio = await loadVault(c, tenantId, 'twilio');
          providerMessageId = await sendTwilio({
            accountSid: twilio.account_sid,
            authToken: twilio.auth_token,
            from: twilio.whatsapp_from || twilio.sms_from || to,
            to: from,
            body: turn.reply,
            channel,
          });
        } else if (provider === 'meta') {
          const meta = await loadVault(c, tenantId, 'whatsapp');
          providerMessageId = await sendMeta({
            phoneNumberId: meta.phone_number_id || process.env.META_PHONE_NUMBER_ID,
            accessToken: meta.access_token || process.env.META_ACCESS_TOKEN,
            graphVersion: meta.graph_version || process.env.META_GRAPH_VERSION || 'v21.0',
            to: from,
            body: turn.reply,
          });
        } else if (demoModeEnabled()) {
          providerMessageId = `demo_${crypto.randomUUID()}`;
        }
      } catch (error) {
        console.error('messaging outbound failed', String(error.message || error).slice(0, 200));
      }
      await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, external_message_id, delivery_status)
         VALUES ($1,$2,'outbound',$3,$4,$5,$6)`,
        [tenantId, conversation.id, channel, turn.reply, providerMessageId, providerMessageId ? 'sent' : 'failed'],
      );
      await c.query(`UPDATE webhook_events SET processing_status='processed', processed_at=now() WHERE id=$1`, [event.id]);
      return {
        duplicate: false,
        conversation_id: conversation.id,
        escalate: turn.escalate,
        lead_intent: turn.lead?.lead_intent,
        lead_temperature: turn.lead?.lead_temperature,
        qualify_handoff: Boolean(turn.qualify_handoff),
      };
      });
      results.push({ accepted: true, ...result });
    }
    const primary = results[0] || { accepted: true };
    res.json({ accepted: true, ...primary, events: results });
  } catch (error) { next(error); }
});

router.post('/followup-send', async (req, res, next) => {
  try {
    const body = req.body || {};
    const headerKey = req.headers['x-tenant-api-key'] || req.headers['x-worker-key'];
    const tenantFromKey = await resolveTenantFromApiKey(headerKey);
    const workerSecret = process.env.FOLLOWUP_WORKER_KEY;
    const { timingSafeEqualString } = require('../http');
    const workerOk = Boolean(workerSecret && headerKey && timingSafeEqualString(headerKey, workerSecret));
    if (!tenantFromKey && !workerOk) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const tenantId = tenantFromKey || (workerOk ? body.tenant_id : null);
    if (!tenantId || !body.lead_id || !body.body) {
      return res.status(400).json({ error: 'tenant_id, lead_id and body are required' });
    }
    const result = await withTenant(tenantId, async (c) => {
      const lead = await c.query(
        `SELECT l.*, c.phone, c.email, c.consent_state
         FROM leads l JOIN customers c ON c.id=l.customer_id
         WHERE l.tenant_id=$1 AND l.id=$2`,
        [tenantId, body.lead_id],
      );
      if (!lead.rows[0]) return { error: 'lead_not_found' };
      const row = lead.rows[0];
      const channel = body.channel || 'sms';
      if (row.lead_status === 'opted_out' || row.consent_state?.[channel] === false || row.consent_state?.opted_out_at) {
        return { skipped: true, reason: 'opted_out' };
      }
      let providerMessageId = null;
      try {
        if (channel === 'email') {
          return { skipped: true, reason: 'email_adapter_not_configured' };
        }
        const twilio = await loadVault(c, tenantId, 'twilio');
        const meta = await loadVault(c, tenantId, 'whatsapp');
        if (twilio.account_sid) {
          providerMessageId = await sendTwilio({
            accountSid: twilio.account_sid,
            authToken: twilio.auth_token,
            from: twilio.whatsapp_from || twilio.sms_from,
            to: row.phone,
            body: body.body,
            channel,
          });
        } else if (meta.phone_number_id && channel === 'whatsapp') {
          providerMessageId = await sendMeta({
            phoneNumberId: meta.phone_number_id,
            accessToken: meta.access_token,
            graphVersion: meta.graph_version,
            to: row.phone,
            body: body.body,
          });
        } else if (demoModeEnabled()) {
          providerMessageId = `demo_${crypto.randomUUID()}`;
        }
      } catch {
        providerMessageId = null;
      }
      return { skipped: false, provider_message_id: providerMessageId, status: providerMessageId ? 'sent' : 'queued' };
    });
    if (result.error) return res.status(404).json(result);
    res.json(result);
  } catch (error) { next(error); }
});

module.exports = router;
