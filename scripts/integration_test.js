'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const BASE = process.env.API_BASE || 'http://127.0.0.1:3001';

async function req(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type'] && !(options.body instanceof URLSearchParams)) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(BASE + path, { ...options, headers });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

async function main() {
  const health = await req('/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);

  const login = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'owner@demo.local', password: 'ChangeMeNow!23' }),
  });
  assert.equal(login.status, 200, login.data.error);
  const token = login.data.token;
  const auth = { Authorization: `Bearer ${token}` };

  const badLogin = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'owner@demo.local', password: 'wrong' }),
  });
  assert.equal(badLogin.status, 401);

  const overview = await req('/api/overview', { headers: auth });
  assert.equal(overview.status, 200);
  assert.ok('total_leads' in overview.data);

  const property = await req('/api/properties', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      property_name: 'Oak Street Test Home',
      city: 'Dallas',
      state: 'TX',
      property_type: 'single_family',
      price: 410000,
      bedrooms: 3,
      bathrooms: 2,
      availability_status: 'available',
      description: 'Verified test listing',
    }),
  });
  assert.equal(property.status, 201, property.data.error);

  const eventId = 'evt-' + crypto.randomUUID();
  const website = await req('/webhooks/website', {
    method: 'POST',
    headers: { 'X-Tenant-Api-Key': process.env.BOOTSTRAP_API_KEY || 'rea_demo_local_ingest_key' },
    body: JSON.stringify({
      event_id: eventId,
      full_name: 'Jordan Miles',
      email: 'jordan.miles@example.invalid',
      phone: '+12145550199',
      intent: 'buy',
      preferred_location: 'Dallas',
      property_type: 'single_family',
      bedrooms: 3,
      bathrooms: 2,
      budget_min: 400000,
      budget_max: 450000,
      purchase_timeline: 'within_30_days',
      message: 'I want to buy a 3 bedroom in Dallas within 30 days. Preapproved around 425k.',
    }),
  });
  assert.equal(website.status, 200, website.data.error);
  assert.equal(website.data.accepted, true);
  assert.ok(website.data.lead_id);
  assert.notEqual(website.data.intent_category, 'COLD');

  const ingestHeaders = { 'X-Tenant-Api-Key': process.env.BOOTSTRAP_API_KEY || 'rea_demo_local_ingest_key' };

  const unauthorized = await req('/webhooks/website', {
    method: 'POST',
    body: JSON.stringify({
      event_id: 'unauth-' + crypto.randomUUID(),
      full_name: 'Unauthorized User',
      email: 'unauth@example.invalid',
      phone: '+12145550000',
    }),
  });
  assert.equal(unauthorized.status, 401);

  const badKey = await req('/webhooks/website', {
    method: 'POST',
    headers: { 'X-Tenant-Api-Key': 'not-a-real-key' },
    body: JSON.stringify({
      event_id: 'badkey-' + crypto.randomUUID(),
      full_name: 'Bad Key',
      email: 'badkey@example.invalid',
    }),
  });
  assert.equal(badKey.status, 401);

  const unauthChat = await req('/webhooks/website/chat', {
    method: 'POST',
    body: JSON.stringify({ message: 'Hello', session_id: crypto.randomUUID() }),
  });
  assert.equal(unauthChat.status, 401);

  const unauthFollow = await req('/webhooks/followup-send', {
    method: 'POST',
    body: JSON.stringify({ tenant_id: '00000000-0000-4000-8000-000000000001', lead_id: website.data.lead_id, body: 'hi' }),
  });
  assert.equal(unauthFollow.status, 401);

  const dup = await req('/webhooks/website', {
    method: 'POST',
    headers: ingestHeaders,
    body: JSON.stringify({
      event_id: eventId,
      full_name: 'Jordan Miles',
      email: 'jordan.miles@example.invalid',
      phone: '+12145550199',
    }),
  });
  assert.equal(dup.status, 200);
  assert.equal(dup.data.duplicate, true);

  const chat = await req('/webhooks/website/chat', {
    method: 'POST',
    headers: ingestHeaders,
    body: JSON.stringify({
      session_id: 'sess-' + crypto.randomUUID(),
      message: 'I want to sell my 4 bedroom house in Dallas, worth about 520000, ready to list within 30 days.',
    }),
  });
  assert.equal(chat.status, 200, chat.data.error);
  assert.ok(chat.data.reply);
  assert.ok(chat.data.session_id);
  assert.equal(chat.data.lead_intent, 'SELL');

  const msgId = 'wa-' + crypto.randomUUID();
  const wa = await req('/webhooks/messaging', {
    method: 'POST',
    body: JSON.stringify({
      provider: 'twilio',
      event_id: msgId,
      MessageSid: msgId,
      message: { from: '+12145550999', to: '+12145550100', channel: 'whatsapp', body: 'Hi, I am looking to rent a condo in Plano.' },
    }),
  });
  assert.equal(wa.status, 200, wa.data.error);
  assert.equal(wa.data.accepted, true);

  const stop = await req('/webhooks/messaging', {
    method: 'POST',
    body: JSON.stringify({
      provider: 'twilio',
      event_id: 'stop-' + crypto.randomUUID(),
      message: { from: '+12145550999', to: '+12145550100', channel: 'whatsapp', body: 'STOP' },
    }),
  });
  assert.equal(stop.status, 200);
  assert.equal(stop.data.opt_out_recorded, true);

  const inbox = await req('/api/inbox', { headers: auth });
  assert.equal(inbox.status, 200);
  assert.ok(Array.isArray(inbox.data.conversations));

  const leads = await req('/api/leads', { headers: auth });
  assert.equal(leads.status, 200);
  assert.ok(leads.data.leads.length >= 1);

  const apptFail = await req('/api/appointments', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ appointment_type: 'phone' }),
  });
  assert.equal(apptFail.status, 400);

  const receptionist = await req('/api/receptionist', { headers: auth });
  assert.equal(receptionist.status, 200);
  assert.ok(receptionist.data.tenant.name);

  const convId = inbox.data.conversations[0]?.id;
  if (convId) {
    const takeover = await req(`/api/inbox/${convId}/takeover`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ resume_ai: false }),
    });
    assert.equal(takeover.status, 200);
    assert.equal(takeover.data.conversation.human_takeover, true);

    const resume = await req(`/api/inbox/${convId}/takeover`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ resume_ai: true }),
    });
    assert.equal(resume.status, 200);
    assert.equal(resume.data.conversation.human_takeover, false);
  }

  const agents = await req('/api/agents', { headers: auth });
  assert.equal(agents.status, 200);

  const reports = await req('/api/reports', { headers: auth });
  assert.equal(reports.status, 200);
  assert.ok(reports.data.factual_metrics);

  const matches = await req(`/api/leads/${website.data.lead_id}/matches`, { headers: auth });
  assert.equal(matches.status, 200);
  assert.ok(Array.isArray(matches.data.properties));

  const availability = await req('/api/appointments/availability', { headers: auth });
  assert.equal(availability.status, 200);
  assert.ok(Array.isArray(availability.data.slots));

  const lead = leads.data.leads.find((row) => row.id === website.data.lead_id) || leads.data.leads[0];
  if (lead && availability.data.slots[0]) {
    const appt = await req('/api/appointments', {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({
        customer_id: lead.customer_id,
        lead_id: lead.id,
        appointment_type: 'phone',
        start_time: availability.data.slots[0].start,
        end_time: availability.data.slots[0].end,
        timezone: 'America/Chicago',
        booking_source: 'dashboard',
      }),
    });
    assert.equal(appt.status, 201, appt.data.error);
  }

  const follow = await req('/api/followups', { headers: auth });
  assert.equal(follow.status, 200);
  assert.ok(Array.isArray(follow.data.sequences));

  const unauth = await req('/api/leads');
  assert.equal(unauth.status, 401);

  const metaMsg = await req('/webhooks/messaging', {
    method: 'POST',
    body: JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { messages: [{ id: 'meta-' + crypto.randomUUID(), from: '12145550888', text: { body: 'Show me condos in Plano' } }], metadata: { phone_number_id: '123', display_phone_number: '12145550100' } } }] }],
    }),
  });
  assert.equal(metaMsg.status, 200, metaMsg.data.error);

  const outId = 'wamid.OUT-' + crypto.randomUUID();
  const metaMulti = await req('/webhooks/messaging', {
    method: 'POST',
    body: JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          value: {
            metadata: { phone_number_id: '123', display_phone_number: '12145550100' },
            contacts: [{ profile: { name: 'Alex' }, wa_id: '12145550887' }],
            messages: [
              { from: '12145550887', id: 'wamid.IN-' + crypto.randomUUID(), type: 'text', text: { body: 'Looking to buy a condo in Austin' } },
              { from: '12145550887', id: 'wamid.IN-' + crypto.randomUUID(), type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: '1', title: 'Yes' } } },
            ],
            statuses: [
              { id: outId, status: 'delivered', timestamp: '1730000002', recipient_id: '12145550887' },
              { id: outId, status: 'read', timestamp: '1730000003', recipient_id: '12145550887' },
            ],
          },
        }],
      }],
    }),
  });
  assert.equal(metaMulti.status, 200, metaMulti.data.error);
  assert.ok(Array.isArray(metaMulti.data.events));
  assert.equal(metaMulti.data.events.length, 4);
  const inboundEvents = metaMulti.data.events.filter((e) => !e.delivery);
  const statusEvents = metaMulti.data.events.filter((e) => e.delivery);
  assert.equal(inboundEvents.length, 2);
  assert.equal(statusEvents.length, 2);
  assert.equal(statusEvents[0].delivery_status, 'delivered');
  assert.equal(statusEvents[1].delivery_status, 'read');

  const dupStatus = await req('/webhooks/messaging', {
    method: 'POST',
    body: JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ value: { metadata: { phone_number_id: '123', display_phone_number: '12145550100' }, statuses: [{ id: outId, status: 'delivered' }] } }] }],
    }),
  });
  assert.equal(dupStatus.status, 200);
  assert.equal(dupStatus.data.events?.[0]?.duplicate, true);

  const playground = await req('/api/receptionist/chat', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({
      session_id: 'play-' + crypto.randomUUID(),
      message: 'I want to rent a 2 bedroom in Plano with a 2000 budget and move in next month.',
    }),
  });
  assert.equal(playground.status, 200, playground.data.error);
  assert.ok(playground.data.reply);
  assert.equal(playground.data.lead_intent, 'RENT');

  const investChat = await req('/webhooks/website/chat', {
    method: 'POST',
    headers: ingestHeaders,
    body: JSON.stringify({
      session_id: 'invest-' + crypto.randomUUID(),
      message: 'I want to invest 500000 in Dallas for cash flow buy and hold over 5 years.',
    }),
  });
  assert.equal(investChat.status, 200, investChat.data.error);
  assert.equal(investChat.data.lead_intent, 'INVEST');

  const landlord = await req('/webhooks/website/chat', {
    method: 'POST',
    headers: ingestHeaders,
    body: JSON.stringify({
      session_id: 'landlord-' + crypto.randomUUID(),
      message: 'I am a landlord and want to rent out my Dallas house for 2800 a month.',
    }),
  });
  assert.equal(landlord.status, 200, landlord.data.error);
  assert.equal(landlord.data.lead_intent, 'RENT_OUT');

  const runFollow = await req('/api/followups/run', { method: 'POST', headers: auth });
  assert.equal(runFollow.status, 200, runFollow.data.error);
  assert.equal(runFollow.data.ran, true);

  const twilioVoice = await req('/webhooks/voice/twilio', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: '+12145550777', To: '+12145550100', CallSid: 'CA' + crypto.randomUUID().replace(/-/g, '') }),
  });
  assert.equal(twilioVoice.status, 200);
  assert.match(String(twilioVoice.data.raw || JSON.stringify(twilioVoice.data)), /Response|Say|Gather|Stream|Thank you|buy/i);

  const sim = await req('/api/voice/simulate', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ message: 'I want to sell my Dallas house, worth about 520000, ready to list within 30 days.' }),
  });
  assert.equal(sim.status, 200, sim.data.error);
  assert.ok(sim.data.reply);
  assert.equal(sim.data.simulated, true);

  const calls = await req('/api/calls', { headers: auth });
  assert.equal(calls.status, 200, calls.data.error);
  assert.ok(Array.isArray(calls.data.calls));

  const marketing = await req('/api/voice/outbound', {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ to: '+12145550777', purpose: 'cold_marketing' }),
  });
  assert.equal(marketing.status, 400);
  assert.equal(marketing.data.code, 'TCPA_PURPOSE');

  console.log('Integration tests passed', {
    lead_id: website.data.lead_id,
    category: website.data.intent_category,
    conversations: inbox.data.conversations.length,
    leads: leads.data.leads.length,
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
