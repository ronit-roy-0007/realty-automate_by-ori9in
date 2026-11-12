'use strict';

const crypto = require('node:crypto');
const { withTenant } = require('../../db');
const { loadVault, loadVoiceCredentials } = require('../credentials');
const { runConversationTurn, nextMissingQuestion, factsFromLead, spokenConversationPrompt } = require('../conversation');
const { extractAndScore, persistQualification, scheduleFollowup, assignEligibleAgent } = require('../qualification');
const { findOrCreateCustomer, findOrCreateOpenLead, findOrCreateConversation, normalizePhone } = require('../identity');
const { listAvailability, createCalendarEvent } = require('../calendar');
const { transcribeUtterance } = require('./stt');
const { synthesizeMulaw } = require('./tts');
const { mulawToPcm16, rmsPcm16 } = require('./audio');
const { spokenReply, wantsHuman, wantsCallback, wantsAppointment } = require('./spoken');

const sessions = new Map();
const ENERGY_THRESHOLD = 380;
const DEFAULT_SILENCE_MS = 900;
const MIN_UTTERANCE_MS = 280;
const BARGE_IN_MS = 180;

function publicBaseUrl(req) {
  const proto = (req && (req.headers['x-forwarded-proto'] || req.protocol)) || 'https';
  const host = req && (req.headers['x-forwarded-host'] || req.get?.('host'));
  if (host) return `${proto}://${host}`.replace(/\/$/, '');
  return String(process.env.PUBLIC_BASE_URL || process.env.WEBHOOK_PUBLIC_URL || '').replace(/\/$/, '');
}

function streamUrl(req, tenantId) {
  const base = publicBaseUrl(req).replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
  return `${base}/webhooks/voice/stream${tenantId ? `?tenant=${encodeURIComponent(tenantId)}` : ''}`;
}

async function loadAgency(client, tenantId) {
  const { rows } = await client.query('SELECT * FROM tenants WHERE id=$1', [tenantId]);
  return rows[0] || {};
}

function interruptGeneration(live) {
  if (!live) return;
  live.generation = (live.generation || 0) + 1;
  live.bargeIn = true;
  live.speaking = false;
  if (live.abortController) {
    try { live.abortController.abort(); } catch { /* ignore */ }
    live.abortController = null;
  }
}

function createLiveSession(meta) {
  const live = {
    id: crypto.randomUUID(),
    tenantId: meta.tenantId,
    callSid: meta.callSid,
    streamSid: null,
    from: meta.from,
    to: meta.to,
    direction: meta.direction || 'inbound',
    purpose: meta.purpose || 'inbound_receptionist',
    customerId: meta.customerId || null,
    leadId: meta.leadId || null,
    conversationId: meta.conversationId || null,
    callRecordId: meta.callRecordId || null,
    ws: null,
    inboundMulaw: [],
    speaking: false,
    bargeIn: false,
    closed: false,
    lastVoiceAt: 0,
    utteranceStartedAt: 0,
    lastEnergy: 0,
    processingTurn: false,
    pendingTurns: [],
    pendingAudio: [],
    generation: 0,
    abortController: null,
    flux: null,
    credentials: {},
    usage: { inbound_bytes: 0, outbound_bytes: 0, turns: 0, stt_ms: 0, tts_ms: 0 },
    startedAt: Date.now(),
  };
  sessions.set(meta.callSid, live);
  return live;
}

function getLiveSession(callSid) {
  return sessions.get(callSid) || null;
}

async function restoreLiveSession(callSid, tenantId) {
  const existing = getLiveSession(callSid);
  if (existing) return existing;
  if (!callSid || !tenantId) return null;
  return withTenant(tenantId, async (c) => {
    const { rows } = await c.query(
      `SELECT * FROM voice_sessions
       WHERE tenant_id=$1 AND provider_call_id=$2 AND session_status='active'
       LIMIT 1`,
      [tenantId, String(callSid)],
    );
    const row = rows[0];
    if (!row) return null;
    const state = row.live_state && typeof row.live_state === 'object' ? row.live_state : {};
    const live = createLiveSession({
      tenantId,
      callSid: String(callSid),
      from: row.from_phone || state.from,
      to: row.to_phone || state.to,
      direction: row.direction || state.direction || 'inbound',
      purpose: row.purpose || state.purpose || 'inbound_receptionist',
      customerId: row.customer_id || state.customerId,
      leadId: row.lead_id || state.leadId,
      conversationId: row.conversation_id || state.conversationId,
      callRecordId: row.call_record_id || state.callRecordId,
    });
    live.generation = Number(row.generation || 0);
    live.usage = row.usage && typeof row.usage === 'object' ? { ...live.usage, ...row.usage } : live.usage;
    return live;
  });
}

function dropLiveSession(callSid) {
  sessions.delete(callSid);
}

function pushInbound(live, mulawChunk) {
  if (!live || live.closed) return { bargeIn: false, endOfTurn: false };
  const buf = Buffer.from(mulawChunk, 'base64');
  live.usage.inbound_bytes += buf.length;
  const pcm = mulawToPcm16(buf);
  const energy = rmsPcm16(pcm);
  live.lastEnergy = energy;
  const now = Date.now();
  const speakingNow = energy >= ENERGY_THRESHOLD;
  if (speakingNow) {
    if (!live.utteranceStartedAt) live.utteranceStartedAt = now;
    live.lastVoiceAt = now;
    live.inboundMulaw.push(buf);
    if (live.speaking && (now - live.utteranceStartedAt) >= BARGE_IN_MS) {
      interruptGeneration(live);
      return { bargeIn: true, endOfTurn: false };
    }
  } else if (live.utteranceStartedAt && live.lastVoiceAt && (now - live.lastVoiceAt) >= DEFAULT_SILENCE_MS) {
    const duration = now - live.utteranceStartedAt;
    if (duration >= MIN_UTTERANCE_MS && live.inboundMulaw.length) {
      return { bargeIn: false, endOfTurn: true };
    }
    live.utteranceStartedAt = 0;
    live.inboundMulaw = [];
  }
  return { bargeIn: false, endOfTurn: false };
}

function takeUtterance(live) {
  const chunks = live.inboundMulaw;
  live.inboundMulaw = [];
  live.utteranceStartedAt = 0;
  live.lastVoiceAt = 0;
  if (!chunks.length) return Buffer.alloc(0);
  return Buffer.concat(chunks);
}

async function persistCallContext({ tenantId, from, callSid, direction, purpose, to }) {
  return withTenant(tenantId, async (c) => {
    const agency = await loadAgency(c, tenantId);
    const found = await findOrCreateCustomer(c, tenantId, {
      phone: from,
      channel: 'voice',
      consent: direction === 'inbound'
        ? { inbound_inquiry: true, inbound_call_at: new Date().toISOString() }
        : {},
    });
    if (direction === 'inbound') {
      await c.query(
        `INSERT INTO consent_records (tenant_id, customer_id, channel, consent_type, status, source, evidence)
         VALUES ($1,$2,'voice','inbound_inquiry','opted_in','inbound_call', jsonb_build_object('call_sid',$3::text))
         ON CONFLICT DO NOTHING`,
        [tenantId, found.id, String(callSid)],
      );
    }
    const lead = await findOrCreateOpenLead(c, tenantId, found.id, 'voice');
    const conversation = await findOrCreateConversation(c, tenantId, {
      customerId: found.id, leadId: lead.id, channel: 'voice', externalId: String(callSid),
    });
    const record = await c.query(
      `INSERT INTO call_records (
         tenant_id, provider, provider_call_id, call_status, customer_id, lead_id, conversation_id,
         direction, from_phone, to_phone, purpose, started_at
       ) VALUES ($1,'twilio',$2,'in_progress',$3,$4,$5,$6,$7,$8,$9,now())
       ON CONFLICT (tenant_id, provider, provider_call_id)
       DO UPDATE SET call_status='in_progress', customer_id=EXCLUDED.customer_id, lead_id=EXCLUDED.lead_id,
                     conversation_id=EXCLUDED.conversation_id, updated_at=now()
       RETURNING *`,
      [tenantId, String(callSid), found.id, lead.id, conversation.id, direction, normalizePhone(from), normalizePhone(to), purpose],
    );
    await c.query(
      `INSERT INTO voice_sessions (
          tenant_id, call_record_id, conversation_id, lead_id, customer_id, provider_call_id,
          session_status, from_phone, to_phone, direction, purpose
        ) VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,$9,$10)
        ON CONFLICT (tenant_id, provider_call_id) DO UPDATE SET
          session_status='active', call_record_id=EXCLUDED.call_record_id,
          conversation_id=EXCLUDED.conversation_id, lead_id=EXCLUDED.lead_id,
          customer_id=EXCLUDED.customer_id, from_phone=EXCLUDED.from_phone,
          to_phone=EXCLUDED.to_phone, direction=EXCLUDED.direction, purpose=EXCLUDED.purpose,
          updated_at=now()`,
      [
        tenantId, record.rows[0].id, conversation.id, lead.id, found.id, String(callSid),
        normalizePhone(from), normalizePhone(to), direction, purpose,
      ],
    );
    return { agency, customer: found, lead, conversation, callRecord: record.rows[0] };
  });
}

async function loadLiveCredentials(live) {
  if (!live?.tenantId) return live?.credentials || {};
  return withTenant(live.tenantId, async (c) => {
    live.credentials = await loadVoiceCredentials(c, live.tenantId);
    return live.credentials;
  });
}

async function greetingFor(tenantId, callSid) {
  return withTenant(tenantId, async (c) => {
    const agency = await loadAgency(c, tenantId);
    const { recordingDisclosure } = require('./tcpa');
    const base = agency.configuration?.greeting
      || `How can I help you with your real estate needs today?`;
    if (callSid) {
      await c.query(
        `UPDATE voice_sessions SET recording_disclosed_at=COALESCE(recording_disclosed_at, now())
         WHERE tenant_id=$1 AND provider_call_id=$2`,
        [tenantId, String(callSid)],
      );
    }
    return `${recordingDisclosure(agency.name)} ${base}`;
  });
}

async function handleUtterance(live, pcm16, spokenOverride) {
  if (!live || live.closed) return { reply: null, escalate: false, hangup: false };
  const sttStarted = Date.now();
  let transcript = spokenOverride || '';
  try {
    if (!transcript) {
      const stt = await transcribeUtterance({
        pcm16,
        credentials: live.credentials || {},
      });
      transcript = stt.text || '';
      live.usage.stt_ms += Date.now() - sttStarted;
    }
    if (!transcript.trim()) {
      return { reply: 'Sorry, I did not catch that. Could you say that again?', escalate: false, hangup: false };
    }

    const result = await withTenant(live.tenantId, async (c) => {
      const agency = await loadAgency(c, live.tenantId);
      const gemini = await loadVault(c, live.tenantId, 'gemini');
      const calendar = await loadVault(c, live.tenantId, 'google_calendar');
      live.credentials = await loadVoiceCredentials(c, live.tenantId);
      await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
         VALUES ($1,$2,'inbound','voice',$3,'received')`,
        [live.tenantId, live.conversationId, transcript],
      );
      const hist = await c.query(
        `SELECT direction, message_content AS text, created_at AS at FROM messages
         WHERE tenant_id=$1 AND conversation_id=$2 ORDER BY created_at DESC LIMIT 20`,
        [live.tenantId, live.conversationId],
      );
      const leadProfile = await c.query('SELECT * FROM leads WHERE id=$1', [live.leadId]);
      const conversation = await c.query('SELECT * FROM conversations WHERE id=$1', [live.conversationId]);
      const customer = await c.query('SELECT * FROM customers WHERE id=$1', [live.customerId]);
      if (conversation.rows[0]?.human_takeover || wantsHuman(transcript)) {
        await c.query(
          `UPDATE conversations SET human_takeover=true, conversation_status='human_requested', updated_at=now() WHERE id=$1`,
          [live.conversationId],
        );
        const agent = await pickTransferTarget(c, live.tenantId, leadProfile.rows[0]);
        return {
          reply: agent?.phone
            ? 'Absolutely. I am transferring you to a licensed agent now. Please stay on the line.'
            : 'I will have a licensed agent call you back as soon as someone is available.',
          escalate: true,
          transferTo: agent?.phone || null,
          agent,
          hangup: !agent?.phone,
          transcript,
          lead: leadProfile.rows[0],
        };
      }
      const turn = await runConversationTurn({
        client: c,
        tenantId: live.tenantId,
        agency,
        lead: leadProfile.rows[0],
        conversation: conversation.rows[0],
        customer: customer.rows[0],
        channel: 'voice',
        text: transcript,
        history: hist.rows.slice().reverse(),
        geminiCreds: { api_key: live.credentials.api_key, model: live.credentials.model || gemini.model, fallback_model: live.credentials.fallback_model },
        calendarCreds: calendar,
      });
      if (wantsAppointment(transcript) && turn.lead) {
        await maybeBookFromSpeech(c, {
          tenantId: live.tenantId,
          agency,
          lead: turn.lead,
          customer: customer.rows[0],
          calendar,
          text: transcript,
        });
      }
      await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
         VALUES ($1,$2,'outbound','voice',$3,'sent')`,
        [live.tenantId, live.conversationId, turn.reply],
      );
      await c.query(
        `UPDATE conversations SET last_message_at=now(), updated_at=now() WHERE id=$1`,
        [live.conversationId],
      );
      await c.query(
        `UPDATE voice_sessions SET known_facts=$3::jsonb, turn_count=turn_count+1, updated_at=now()
         WHERE tenant_id=$1 AND provider_call_id=$2`,
        [live.tenantId, live.callSid, JSON.stringify(turn.facts || {})],
      );
      const missing = nextMissingQuestion(turn.lead?.lead_intent || 'UNKNOWN', turn.facts || factsFromLead(turn.lead), []);
      return {
        reply: spokenReply(turn.reply),
        escalate: turn.escalate,
        hangup: false,
        transcript,
        lead: turn.lead,
        next_question: missing,
      };
    });
    live.usage.turns += 1;
    return result;
  } catch (error) {
    return {
      reply: 'I am having a brief issue. A licensed agent will follow up with you shortly.',
      escalate: true,
      hangup: false,
      error: error.message,
    };
  }
}

async function persistLiveState(live, extra = {}) {
  if (!live?.tenantId || !live.callSid) return;
  try {
    await withTenant(live.tenantId, async (c) => {
      await c.query(
        `UPDATE voice_sessions SET
           live_state=$3::jsonb, generation=$4, stream_sid=$5, turn_count=$6, usage=$7::jsonb, updated_at=now()
         WHERE tenant_id=$1 AND provider_call_id=$2`,
        [
          live.tenantId,
          live.callSid,
          JSON.stringify({
            customerId: live.customerId,
            leadId: live.leadId,
            conversationId: live.conversationId,
            callRecordId: live.callRecordId,
            from: live.from,
            to: live.to,
            direction: live.direction,
            purpose: live.purpose,
            ...extra,
          }),
          live.generation || 0,
          live.streamSid || null,
          live.usage?.turns || 0,
          JSON.stringify(live.usage || {}),
        ],
      );
    });
  } catch { /* persistence is best-effort during a live call */ }
}

async function pickTransferTarget(client, tenantId, lead) {
  const { rows } = await client.query(
    `SELECT a.* FROM agents a
     WHERE a.tenant_id=$1 AND a.status='active' AND a.phone IS NOT NULL AND a.phone <> ''
     ORDER BY CASE WHEN $2::uuid IS NOT NULL AND a.id=(SELECT assigned_agent_id FROM leads WHERE id=$2) THEN 0 ELSE 1 END, a.updated_at ASC
     LIMIT 5`,
    [tenantId, lead?.id || null],
  );
  return rows[0] || null;
}

async function maybeBookFromSpeech(client, { tenantId, agency, lead, customer, calendar, text }) {
  if (!/\b(yes|book|schedule|that works|confirm)\b/i.test(text)) return null;
  try {
    const slots = await listAvailability({
      credentials: calendar,
      timezone: agency.timezone || 'America/Chicago',
    });
    const slot = slots.slots?.[0];
    if (!slot) return null;
    const created = await client.query(
      `INSERT INTO appointments (tenant_id, customer_id, lead_id, agent_id, appointment_type, start_time, end_time, timezone, status, booking_source, metadata)
       VALUES ($1,$2,$3,$4,'phone',$5,$6,$7,'pending_confirmation','voice','{}'::jsonb)
       RETURNING *`,
      [tenantId, customer.id, lead.id, lead.assigned_agent_id || null, slot.start, slot.end, slot.timezone || agency.timezone || 'America/Chicago'],
    );
    await client.query(`UPDATE leads SET lead_status='appointment_pending', updated_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, lead.id]);
    if (calendar) {
      try {
        const event = await createCalendarEvent({
          credentials: calendar,
          summary: `Aether Realty consult — ${customer.full_name || 'customer'}`,
          start: slot.start,
          end: slot.end,
          timezone: slot.timezone,
        });
        await client.query(
          `UPDATE appointments SET calendar_event_id=$3, calendar_provider=$4 WHERE tenant_id=$1 AND id=$2`,
          [tenantId, created.rows[0].id, event.id, event.provider],
        );
      } catch { /* calendar optional */ }
    }
    return created.rows[0];
  } catch {
    return null;
  }
}

async function synthesizeReply(live, text) {
  const ttsStarted = Date.now();
  const mulaw = await synthesizeMulaw({ text, credentials: live.credentials || {} });
  live.usage.tts_ms += Date.now() - ttsStarted;
  live.usage.outbound_bytes += mulaw.length;
  return mulaw;
}

async function finalizeCall(live, { status = 'completed', outcome = 'completed', transcriptExtra = '' } = {}) {
  if (!live || !live.tenantId) return;
  try {
    await withTenant(live.tenantId, async (c) => {
      const messages = await c.query(
        `SELECT direction, message_content FROM messages WHERE tenant_id=$1 AND conversation_id=$2 ORDER BY created_at ASC`,
        [live.tenantId, live.conversationId],
      );
      const transcript = messages.rows.map((row) => `${row.direction === 'inbound' ? 'Customer' : 'AI'}: ${row.message_content}`).join('\n')
        + (transcriptExtra ? `\n${transcriptExtra}` : '');
      const lead = await c.query('SELECT * FROM leads WHERE id=$1', [live.leadId]);
      const duration = Math.max(0, Math.round((Date.now() - live.startedAt) / 1000));
      const summary = buildSummary(lead.rows[0], outcome);
      await c.query(
        `UPDATE call_records SET
           call_status=$3, outcome=$4, duration=$5, transcript=$6, summary=$7,
           extracted_data=$8::jsonb, usage=$9::jsonb, ended_at=now(), updated_at=now()
         WHERE tenant_id=$1 AND provider_call_id=$2`,
        [
          live.tenantId, live.callSid, status, outcome, duration, transcript, summary,
          JSON.stringify({
            lead_intent: lead.rows[0]?.lead_intent,
            lead_temperature: lead.rows[0]?.lead_temperature,
            lead_score: lead.rows[0]?.intent_score,
          }),
          JSON.stringify(live.usage || {}),
        ],
      );
      await c.query(
        `UPDATE voice_sessions SET session_status=$3, usage=$4::jsonb, live_state='{}'::jsonb, updated_at=now()
         WHERE tenant_id=$1 AND provider_call_id=$2`,
        [live.tenantId, live.callSid, status === 'transferred' ? 'transferred' : 'completed', JSON.stringify(live.usage || {})],
      );
    });
  } finally {
    live.closed = true;
    interruptGeneration(live);
    if (live.flux) {
      try { live.flux.close(); } catch { /* ignore */ }
      live.flux = null;
    }
    dropLiveSession(live.callSid);
  }
}

function buildSummary(lead, outcome) {
  if (!lead) return `Call ${outcome}.`;
  return [
    `Intent ${lead.lead_intent || 'UNKNOWN'}`,
    `temperature ${lead.lead_temperature || 'PENDING'}`,
    `score ${lead.intent_score ?? 'n/a'}`,
    lead.preferred_location ? `location ${lead.preferred_location}` : null,
    `outcome ${outcome}`,
  ].filter(Boolean).join('. ') + '.';
}

function enqueuePendingTurn(live, text) {
  const spoken = String(text || '').trim();
  if (!live || live.closed || !spoken) return;
  live.pendingTurns = live.pendingTurns || [];
  live.pendingTurns.push(spoken);
}

function takePendingTurn(live) {
  if (!live?.pendingTurns?.length) return '';
  return live.pendingTurns.shift();
}

async function persistInboundTranscript(live, transcript) {
  if (!live?.tenantId || !live.conversationId || !transcript) return;
  await withTenant(live.tenantId, async (c) => {
    await c.query(
      `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
       VALUES ($1,$2,'inbound','voice',$3,'received')`,
      [live.tenantId, live.conversationId, transcript],
    );
  });
}

async function persistOutboundTranscript(live, reply, facts = {}) {
  if (!live?.tenantId || !live.conversationId || !reply) return;
  await withTenant(live.tenantId, async (c) => {
    await c.query(
      `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
       VALUES ($1,$2,'outbound','voice',$3,'sent')`,
      [live.tenantId, live.conversationId, reply],
    );
    await c.query(
      `UPDATE conversations SET last_message_at=now(), updated_at=now() WHERE id=$1`,
      [live.conversationId],
    );
    await c.query(
      `UPDATE voice_sessions SET known_facts=$3::jsonb, turn_count=turn_count+1, updated_at=now()
       WHERE tenant_id=$1 AND provider_call_id=$2`,
      [live.tenantId, live.callSid, JSON.stringify(facts || {})],
    );
  });
}

async function prepareStreamTurn(live, spokenOverride) {
  if (!live || live.closed) return { reply: null, prompt: null, escalate: false, hangup: false };
  const transcript = String(spokenOverride || '').trim();
  if (!transcript) {
    return { reply: 'Sorry, I did not catch that. Could you say that again?', prompt: null, escalate: false, hangup: false };
  }
  await persistInboundTranscript(live, transcript);
  return withTenant(live.tenantId, async (c) => {
    const agency = await loadAgency(c, live.tenantId);
    const calendar = await loadVault(c, live.tenantId, 'google_calendar');
    live.credentials = await loadVoiceCredentials(c, live.tenantId);
    const hist = await c.query(
      `SELECT direction, message_content AS text, created_at AS at FROM messages
       WHERE tenant_id=$1 AND conversation_id=$2 ORDER BY created_at DESC LIMIT 20`,
      [live.tenantId, live.conversationId],
    );
    const leadProfile = await c.query('SELECT * FROM leads WHERE id=$1', [live.leadId]);
    const conversation = await c.query('SELECT * FROM conversations WHERE id=$1', [live.conversationId]);
    const customer = await c.query('SELECT * FROM customers WHERE id=$1', [live.customerId]);
    if (conversation.rows[0]?.human_takeover || wantsHuman(transcript)) {
      await c.query(
        `UPDATE conversations SET human_takeover=true, conversation_status='human_requested', updated_at=now() WHERE id=$1`,
        [live.conversationId],
      );
      const agent = await pickTransferTarget(c, live.tenantId, leadProfile.rows[0]);
      const reply = agent?.phone
        ? 'Absolutely. I am transferring you to a licensed agent now. Please stay on the line.'
        : 'I will have a licensed agent call you back as soon as someone is available.';
      return {
        reply,
        prompt: null,
        escalate: true,
        transferTo: agent?.phone || null,
        agent,
        hangup: !agent?.phone,
        transcript,
        lead: leadProfile.rows[0],
        facts: factsFromLead(leadProfile.rows[0]),
      };
    }
    const existingFacts = factsFromLead(leadProfile.rows[0]);
    const intent = leadProfile.rows[0]?.lead_intent || 'UNKNOWN';
    const pending = nextMissingQuestion(intent, existingFacts, []);
    const prompt = spokenConversationPrompt({
      agency,
      history: hist.rows.slice().reverse(),
      text: transcript,
      facts: existingFacts,
      intent,
      nextQuestion: pending?.question,
    });
    return {
      reply: null,
      prompt,
      escalate: false,
      hangup: false,
      transcript,
      lead: leadProfile.rows[0],
      facts: existingFacts,
      calendar,
      agency,
      customer: customer.rows[0],
    };
  });
}

async function syncStreamTurn(live, { transcript, spoken, interrupted }) {
  if (!live || live.closed || interrupted || !spoken) return null;
  try {
    return withTenant(live.tenantId, async (c) => {
      const agency = await loadAgency(c, live.tenantId);
      live.credentials = await loadVoiceCredentials(c, live.tenantId);
      const calendar = await loadVault(c, live.tenantId, 'google_calendar');
      const leadProfile = await c.query('SELECT * FROM leads WHERE id=$1', [live.leadId]);
      const customer = await c.query('SELECT * FROM customers WHERE id=$1', [live.customerId]);
      const { merged, scored, failed } = await extractAndScore({
        transcript,
        existingFacts: factsFromLead(leadProfile.rows[0]),
        apiKey: live.credentials.api_key,
        model: live.credentials.model,
        fallbackModel: live.credentials.fallback_model,
      });
      const saved = live.leadId
        ? await persistQualification(c, live.tenantId, live.leadId, scored, merged, failed ? 'pending_retry' : 'completed', failed ? 'extraction_failed' : null)
        : null;
      if (saved && ['HOT', 'MEDIUM'].includes(saved.lead_temperature || saved.intent_category)) {
        await assignEligibleAgent(c, live.tenantId, saved.id, saved.preferred_location, saved.property_type, saved.lead_intent);
      }
      if (saved) await scheduleFollowup(c, live.tenantId, saved, 'voice');
      if (wantsAppointment(transcript) && (saved || leadProfile.rows[0])) {
        await maybeBookFromSpeech(c, {
          tenantId: live.tenantId,
          agency,
          lead: saved || leadProfile.rows[0],
          customer: customer.rows[0],
          calendar,
          text: transcript,
        });
      }
      await c.query(
        `INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, delivery_status)
         VALUES ($1,$2,'outbound','voice',$3,'sent')`,
        [live.tenantId, live.conversationId, spoken],
      );
      await c.query(
        `UPDATE conversations SET last_message_at=now(), updated_at=now() WHERE id=$1`,
        [live.conversationId],
      );
      await c.query(
        `UPDATE voice_sessions SET known_facts=$3::jsonb, turn_count=turn_count+1, updated_at=now()
         WHERE tenant_id=$1 AND provider_call_id=$2`,
        [live.tenantId, live.callSid, JSON.stringify(merged || {})],
      );
      live.usage.turns += 1;
      return { facts: merged, scored, lead: saved };
    });
  } catch {
    await persistOutboundTranscript(live, spoken).catch(() => {});
    live.usage.turns += 1;
    return null;
  }
}

async function handleGatherTurn({ tenantId, callSid, from, to, speech, digits, direction = 'inbound', purpose = 'inbound_receptionist' }) {
  let live = getLiveSession(callSid);
  if (!live) {
    const ctx = await persistCallContext({ tenantId, from, callSid, direction, purpose, to });
    live = createLiveSession({
      tenantId, callSid, from, to, direction, purpose,
      customerId: ctx.customer.id, leadId: ctx.lead.id, conversationId: ctx.conversation.id, callRecordId: ctx.callRecord.id,
    });
  }
  const spoken = String(speech || '').trim() || (digits ? `Pressed ${digits}` : '');
  if (!spoken) {
    return { reply: 'Are you looking to buy, sell, rent, or invest?', escalate: false, transferTo: null, hangup: false };
  }
  return handleUtterance(live, Buffer.alloc(0), spoken);
}

module.exports = {
  sessions,
  publicBaseUrl,
  streamUrl,
  createLiveSession,
  getLiveSession,
  dropLiveSession,
  persistCallContext,
  greetingFor,
  pushInbound,
  takeUtterance,
  handleUtterance,
  handleGatherTurn,
  synthesizeReply,
  finalizeCall,
  pickTransferTarget,
  wantsHuman,
  wantsCallback,
  spokenReply,
  interruptGeneration,
  persistLiveState,
  loadLiveCredentials,
  restoreLiveSession,
  enqueuePendingTurn,
  takePendingTurn,
  prepareStreamTurn,
  persistOutboundTranscript,
  syncStreamTurn,
};
