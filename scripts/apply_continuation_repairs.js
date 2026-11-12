'use strict';

const fs = require('node:fs');
const path = require('node:path');

const dir = path.resolve(__dirname, '..', 'workflows');

function load(file) {
  return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
}
function save(file, data) {
  fs.writeFileSync(path.join(dir, file), JSON.stringify(data, null, 2) + '\n');
}
function nodeByName(wf, name) {
  const node = (wf.nodes || []).find((n) => n.name === name);
  if (!node) throw new Error(`Missing node ${name}`);
  return node;
}

const persistSql = fs.readFileSync(path.join(dir, 'code', '03_persist_inbound.sql'), 'utf8');
const scoringJs = fs.readFileSync(path.join(dir, 'code', 'lead_scoring_node.js'), 'utf8');

const wf03 = load('03_messaging_channel_integration.json');
nodeByName(wf03, 'Persist inbound message').parameters.query = persistSql;
nodeByName(wf03, 'AI Conversation Engine').parameters.workflowId = {
  __rl: true,
  value: 'AiConvEngine16Aether01',
  mode: 'id',
  cachedResultName: '16 AI Conversation Engine',
};

if (!wf03.nodes.some((n) => n.name === 'Bind tenant context')) {
  wf03.nodes.push({
    id: '3b7e1c2a-9f04-4d8e-b1c6-0a12d4e5f678',
    name: 'Bind tenant context',
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [650, 0],
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `const row = $input.first() ? $input.first().json : {};
const normalized = $('Normalize message and opt-out').first().json;
const payload = row.payload && typeof row.payload === 'object' ? row.payload : normalized;
const tenantId = row.tenant_id || $env.DEFAULT_TENANT_ID;
if (!tenantId) throw new Error('Unable to resolve tenant from provider mapping or DEFAULT_TENANT_ID');
return [{ json: { ...payload, tenant_id: tenantId, payload } }];`,
    },
  });
  wf03.connections['Resolve provider tenant'] = {
    main: [[{ node: 'Bind tenant context', type: 'main', index: 0 }]],
  };
  wf03.connections['Bind tenant context'] = {
    main: [[{ node: 'Persist inbound message', type: 'main', index: 0 }]],
  };
}
wf03.connections['Persist inbound message'] = {
  main: [[{ node: 'Should run AI', type: 'main', index: 0 }]],
};
save('03_messaging_channel_integration.json', wf03);

const wf16 = load('16_ai_conversation_engine.json');
nodeByName(wf16, 'Load conversation context').parameters.query = `WITH tenant_context AS MATERIALIZED (
  SELECT set_config('app.tenant_id', $1, true) AS configured_tenant
), ctx AS (
  SELECT c.id AS conversation_id, c.tenant_id, c.customer_id, c.lead_id, c.channel, c.human_takeover,
         cu.full_name, cu.phone, cu.email, cu.normalized_phone, t.name AS agency_name, t.business_phone, t.configuration
  FROM conversations c
  JOIN customers cu ON cu.id = c.customer_id
  JOIN tenants t ON t.id = c.tenant_id
  CROSS JOIN tenant_context
  WHERE c.tenant_id = $1::uuid AND c.id = $2::uuid
  LIMIT 1
), hist AS (
  SELECT jsonb_agg(jsonb_build_object('direction', m.direction, 'text', m.message_content, 'at', m.created_at) ORDER BY m.created_at ASC) AS history
  FROM (
    SELECT * FROM messages
    WHERE tenant_id = $1::uuid AND conversation_id = $2::uuid
    ORDER BY created_at DESC
    LIMIT 20
  ) m
)
SELECT ctx.*, COALESCE(hist.history, '[]'::jsonb) AS history,
  (SELECT jsonb_build_object(
     'intent', l.buying_intent, 'budget_min', l.budget_min, 'budget_max', l.budget_max,
     'location', l.preferred_location, 'property_type', l.property_type,
     'bedrooms', l.bedrooms, 'bathrooms', l.bathrooms, 'timeline', l.purchase_timeline
   ) FROM leads l WHERE l.id = ctx.lead_id) AS lead_profile
FROM ctx CROSS JOIN hist;`;
nodeByName(wf16, 'Load conversation context').typeVersion = 2.6;
nodeByName(wf16, 'Set human takeover').typeVersion = 2.6;
nodeByName(wf16, 'Save outbound message').typeVersion = 2.6;
nodeByName(wf16, 'Prepare conversation prompt').typeVersion = 2;
nodeByName(wf16, 'Parse AI response').typeVersion = 2;
nodeByName(wf16, 'Prepare outbound record').typeVersion = 2;
nodeByName(wf16, 'Gemini conversation response').typeVersion = 4.2;
nodeByName(wf16, 'Send via Twilio').typeVersion = 4.2;
nodeByName(wf16, 'Send via Meta Cloud API').typeVersion = 4.2;

nodeByName(wf16, 'Prepare conversation prompt').parameters.jsCode = `const ctx = $input.first().json;
const incoming = $('When called by Workflow 03').first().json;
const history = Array.isArray(ctx.history) ? ctx.history : [];
const config = ctx.configuration || {};
const agencyInfo = config.agency_profile || {};
const latest = incoming.message_content || incoming.message?.body || incoming.body || '';
const channel = incoming.channel || ctx.channel || 'whatsapp';
const customerPhone = incoming.customer_phone || ctx.phone || ctx.normalized_phone || incoming.message?.from || '';
const prompt = \`You are the helpful, professional real-estate assistant for \${ctx.agency_name || 'the real estate agency'}. Reply in concise natural language suitable for \${channel}. Ask at most ONE useful question per turn. Do not claim a property is available, quote unverified prices, provide legal/financial advice, or invent agency policies. If you do not know, say so and offer a human agent. If the customer requests a human, is distressed, asks for negotiation/legal/financial advice, or the matter is sensitive, set escalate=true and politely offer handoff. Do not assess or infer protected characteristics or Fair Housing attributes. Extract only facts the customer voluntarily states. Do not classify a lead here.
Agency information (only use if present): \${JSON.stringify(agencyInfo)}
Business hours: \${JSON.stringify(config.business_hours || {})}
Greeting: \${config.greeting || ''}
Known lead profile: \${JSON.stringify(ctx.lead_profile || {})}
Recent conversation (oldest first): \${JSON.stringify(history)}
Latest customer message: \${latest}
Return ONLY JSON: {"reply":"...","escalate":false,"escalation_reason":null,"facts":{"buying_intent":null,"budget_min":null,"budget_max":null,"preferred_location":null,"property_type":null,"bedrooms":null,"bathrooms":null,"purchase_timeline":null}}. Use null for unknown facts.\`;
return [{ json: {
  ...ctx,
  ...incoming,
  agency_name: ctx.agency_name,
  channel,
  customer_phone: customerPhone,
  message_content: latest,
  provider: incoming.provider || ctx.provider || 'twilio',
  prompt,
} }];`;

nodeByName(wf16, 'Parse AI response').parameters.jsCode = `const base = $('Prepare conversation prompt').first().json;
const raw = $input.first().json.candidates?.[0]?.content?.parts?.[0]?.text;
const config = base.configuration || {};
if (!raw) {
  return [{ json: {
    ...base,
    reply: config.fallback_message || 'I am having trouble responding right now. A team member will contact you shortly.',
    escalate: true,
    escalation_reason: 'empty_gemini_response',
    facts: {},
  } }];
}
let parsed;
try {
  parsed = JSON.parse(String(raw).replace(/^\\\`\\\`\\\`json\\s*/i, '').replace(/\\\`\\\`\\\`$/, '').trim());
} catch (error) {
  return [{ json: {
    ...base,
    reply: config.fallback_message || 'I am having trouble responding right now. A team member will contact you shortly.',
    escalate: true,
    escalation_reason: 'invalid_gemini_json',
    facts: {},
  } }];
}
const reply = String(parsed.reply || '').trim() || (config.fallback_message || 'A licensed agent will follow up with you shortly.');
return [{ json: { ...base, reply, escalate: Boolean(parsed.escalate), escalation_reason: parsed.escalation_reason || null, facts: parsed.facts || {} } }];`;

nodeByName(wf16, 'Set human takeover').parameters.query = `WITH tenant_context AS MATERIALIZED (
  SELECT set_config('app.tenant_id', $1, true) AS configured_tenant
)
UPDATE conversations
SET human_takeover = true, conversation_status = 'human_requested', updated_at = now()
FROM tenant_context
WHERE conversations.tenant_id = $1::uuid AND conversations.id = $2::uuid
RETURNING conversations.id AS conversation_id, conversations.tenant_id, conversations.human_takeover, conversations.conversation_status;`;

if (!wf16.nodes.some((n) => n.name === 'Restore conversation payload')) {
  wf16.nodes.push({
    id: 'c91e4b77-2a18-4d3f-9c0e-7b6a5d4c3e21',
    name: 'Restore conversation payload',
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position: [1680, 120],
    parameters: {
      mode: 'runOnceForAllItems',
      jsCode: `const base = $('Parse AI response').first().json;
return [{ json: { ...base, human_takeover: true, conversation_status: 'human_requested' } }];`,
    },
  });
}

nodeByName(wf16, 'Send via Twilio').parameters.bodyParameters = {
  parameters: [
    { name: 'From', value: "={{ ($json.channel === 'whatsapp' ? 'whatsapp:' : '') + (($json.channel === 'whatsapp' ? $env.TWILIO_WHATSAPP_FROM : $env.TWILIO_SMS_FROM) || $env.TWILIO_WHATSAPP_FROM || '') }}" },
    { name: 'To', value: "={{ ($json.channel === 'whatsapp' ? 'whatsapp:' : '') + String($json.customer_phone || '').replace(/^whatsapp:/,'') }}" },
    { name: 'Body', value: '={{ $json.reply }}' },
  ],
};
nodeByName(wf16, 'Send via Twilio').onError = 'continueRegularOutput';
nodeByName(wf16, 'Send via Meta Cloud API').onError = 'continueRegularOutput';
nodeByName(wf16, 'Gemini conversation response').onError = 'continueRegularOutput';

nodeByName(wf16, 'Prepare outbound record').parameters.jsCode = `const base = $('Parse AI response').first().json;
const response = $input.first().json || {};
const providerId = response.sid || response.messages?.[0]?.id || null;
const failed = Boolean(response.error || response.message && !providerId && (response.status >= 400 || response.code));
return [{ json: { ...base, provider_message_id: providerId, delivery_status: providerId ? 'sent' : 'queued', send_failed: failed && !providerId } }];`;

nodeByName(wf16, 'Save outbound message').parameters.query = `WITH tenant_context AS MATERIALIZED (
  SELECT set_config('app.tenant_id', $1, true) AS configured_tenant
)
INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, external_message_id, delivery_status)
SELECT $1::uuid, $2::uuid, 'outbound', $3, $4, NULLIF($5, ''), COALESCE(NULLIF($6, ''), 'sent')
FROM tenant_context
ON CONFLICT DO NOTHING;
UPDATE conversations SET last_message_at = now(), updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid;
SELECT $1::uuid AS tenant_id, $2::uuid AS conversation_id, $7::text AS event_id, $8::text AS event_type, true AS is_new_message, $4::text AS reply;`;
nodeByName(wf16, 'Save outbound message').parameters.options.queryReplacement =
  "={{ [$json.tenant_id,$json.conversation_id,$json.channel,$json.reply,$json.provider_message_id,$json.delivery_status,$json.event_id,$json.event_type] }}";

wf16.connections['Set human takeover'] = {
  main: [[{ node: 'Notify human takeover', type: 'main', index: 0 }]],
};
wf16.connections['Notify human takeover'] = {
  main: [[{ node: 'Restore conversation payload', type: 'main', index: 0 }]],
};
wf16.connections['Restore conversation payload'] = {
  main: [[{ node: 'Is Twilio provider', type: 'main', index: 0 }]],
};
wf16.meta = wf16.meta || {};
wf16.meta.description = 'Conversational WhatsApp/SMS engine: context, Gemini reply, Twilio/Meta send, takeover, outbound persistence.';
wf16.settings = {
  executionOrder: 'v1',
  saveManualExecutions: true,
  saveExecutionProgress: true,
  saveDataErrorExecution: 'all',
  saveDataSuccessExecution: 'all',
  timezone: 'America/Chicago',
};
save('16_ai_conversation_engine.json', wf16);

const wf04 = load('04_ai_lead_qualification.json');
nodeByName(wf04, 'Deterministic score').parameters.jsCode = scoringJs;
nodeByName(wf04, 'Gemini structured extraction').parameters.url =
  "={{ 'https://generativelanguage.googleapis.com/v1beta/models/' + $env.GEMINI_MODEL + ':generateContent' }}";
nodeByName(wf04, 'Gemini fallback extraction').parameters.url =
  "={{ 'https://generativelanguage.googleapis.com/v1beta/models/' + $env.GEMINI_FALLBACK_MODEL + ':generateContent' }}";
nodeByName(wf04, 'Prepare qualification retry record').id = 'd4e5f6a7-b8c9-4012-8345-6789abcdef01';
nodeByName(wf04, 'Mark qualification pending retry').id = 'e5f6a7b8-c9d0-4123-9456-789abcdef012';

if (!wf04.nodes.some((n) => n.name === 'Is PENDING')) {
  wf04.nodes.push({
    id: 'a1b2c3d4-e5f6-4789-8abc-def012345678',
    name: 'Is PENDING',
    type: 'n8n-nodes-base.if',
    typeVersion: 2.2,
    position: [1820, 180],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{
          leftValue: '={{ $json.intent_category }}',
          rightValue: 'PENDING',
          operator: { type: 'string', operation: 'equals' },
        }],
        combinator: 'and',
      },
      options: {},
    },
  });
}
wf04.connections['Is MEDIUM'] = {
  main: [
    [{ node: 'Route MEDIUM to nurture', type: 'main', index: 0 }],
    [{ node: 'Is PENDING', type: 'main', index: 0 }],
  ],
};
wf04.connections['Is PENDING'] = {
  main: [
    [],
    [{ node: 'Route COLD to engagement', type: 'main', index: 0 }],
  ],
};
save('04_ai_lead_qualification.json', wf04);

const wf05 = load('05_hot_lead_booking.json');
try {
  const persist = nodeByName(wf05, 'Persist appointment');
  persist.parameters.query = persist.parameters.query.replace(
    'ON CONFLICT (tenant_id,calendar_provider,calendar_event_id) DO NOTHING',
    'ON CONFLICT (tenant_id, calendar_provider, calendar_event_id) WHERE calendar_event_id IS NOT NULL DO NOTHING',
  );
  save('05_hot_lead_booking.json', wf05);
} catch { /* keep existing */ }

console.log('Applied continuation repairs to workflows 03, 16, 04, 05');
