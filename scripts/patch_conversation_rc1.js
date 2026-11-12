'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const WF = path.join(ROOT, 'workflows');

function load(file) {
  return JSON.parse(fs.readFileSync(path.join(WF, file), 'utf8'));
}
function save(file, data) {
  fs.writeFileSync(path.join(WF, file), JSON.stringify(data, null, 2) + '\n');
}
function nodeByName(wf, name) {
  const node = (wf.nodes || []).find((n) => n.name === name);
  if (!node) throw new Error(`Missing node ${name}`);
  return node;
}
function upsertNode(wf, node) {
  const idx = wf.nodes.findIndex((n) => n.name === node.name);
  if (idx >= 0) wf.nodes[idx] = { ...wf.nodes[idx], ...node, parameters: { ...wf.nodes[idx].parameters, ...node.parameters } };
  else wf.nodes.push(node);
}

const persistSql = fs.readFileSync(path.join(WF, 'code', '03_persist_inbound.sql'), 'utf8');
const normalizeJs = fs.readFileSync(path.join(WF, 'code', '03_normalize_message.js'), 'utf8');
const sanitizeFactsJs = fs.readFileSync(path.join(WF, 'code', '16_sanitize_facts.js'), 'utf8');
const parseJs = fs.readFileSync(path.join(WF, 'code', '16_parse_ai_response.js'), 'utf8');
const outboundJs = fs.readFileSync(path.join(WF, 'code', '16_prepare_outbound.js'), 'utf8');
const persistFactsSql = fs.readFileSync(path.join(WF, 'code', '16_persist_facts.sql'), 'utf8');
const saveOutboundSql = fs.readFileSync(path.join(WF, 'code', '16_save_outbound.sql'), 'utf8');

const wf03 = load('03_messaging_channel_integration.json');
nodeByName(wf03, 'Normalize message and opt-out').parameters.jsCode = normalizeJs;
nodeByName(wf03, 'Persist inbound message').parameters.query = persistSql;
nodeByName(wf03, 'Persist inbound message').parameters.options = {
  ...(nodeByName(wf03, 'Persist inbound message').parameters.options || {}),
  queryBatching: 'independently',
  queryReplacement: '={{ [$json.tenant_id, JSON.stringify($json.payload)] }}',
  replaceEmptyStrings: true,
};
nodeByName(wf03, 'Resolve provider tenant').parameters.options = {
  ...(nodeByName(wf03, 'Resolve provider tenant').parameters.options || {}),
  queryBatching: 'independently',
  queryReplacement: '={{ [$json.provider, JSON.stringify($json), $json.provider_account_id || $json.message.to] }}',
  replaceEmptyStrings: true,
};
nodeByName(wf03, 'Bind tenant context').parameters.mode = 'runOnceForAllItems';
nodeByName(wf03, 'Bind tenant context').parameters.jsCode = `const rows = $input.all();
const normalizedAll = $('Normalize message and opt-out').all();
return rows.map((item, idx) => {
  const row = item.json || {};
  const normalized = (normalizedAll[idx] && normalizedAll[idx].json) || $('Normalize message and opt-out').first().json;
  const payload = row.payload && typeof row.payload === 'object' ? row.payload : normalized;
  const tenantId = row.tenant_id || $env.DEFAULT_TENANT_ID;
  if (!tenantId) throw new Error('Unable to resolve tenant from provider mapping or DEFAULT_TENANT_ID');
  return { json: { ...payload, tenant_id: tenantId, payload } };
});`;
nodeByName(wf03, 'Should run AI').parameters.conditions.conditions[0].leftValue =
  "={{ $json.event_type === 'inbound_message' && $json.is_new_message === true && $json.human_takeover !== true }}";
wf03.meta = wf03.meta || {};
wf03.meta.description = 'WhatsApp/Twilio/Meta inbound adapter: native Meta envelope expand, persist, opt-out, delivery status, then Workflow 16.';
save('03_messaging_channel_integration.json', wf03);

const wf16 = load('16_ai_conversation_engine.json');
nodeByName(wf16, 'Check duplicate and takeover').parameters.conditions.conditions[0].leftValue =
  "={{ $json.is_new_message === true && $json.human_takeover !== true && $json.event_type === 'inbound_message' }}";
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
     'intent', l.buying_intent, 'lead_intent', l.lead_intent, 'budget_min', l.budget_min, 'budget_max', l.budget_max,
     'location', l.preferred_location, 'property_type', l.property_type,
     'bedrooms', l.bedrooms, 'bathrooms', l.bathrooms, 'timeline', l.purchase_timeline,
     'qualification_status', l.qualification_status
   ) FROM leads l WHERE l.id = ctx.lead_id AND l.tenant_id = ctx.tenant_id) AS lead_profile
FROM ctx CROSS JOIN hist;`;

nodeByName(wf16, 'Prepare conversation prompt').parameters.jsCode = `const ctx = $input.first().json;
const incoming = $('When called by Workflow 03').first().json;
const history = Array.isArray(ctx.history) ? ctx.history : [];
const config = ctx.configuration || {};
const agencyInfo = config.agency_profile || {};
const latest = incoming.message_content || incoming.message?.body || incoming.body || '';
const channel = incoming.channel || ctx.channel || 'whatsapp';
const customerPhone = incoming.customer_phone || ctx.phone || ctx.normalized_phone || incoming.message?.from || '';
const prompt = \`You are the helpful, professional real-estate assistant for \${ctx.agency_name || 'the real estate agency'}. Reply in concise natural language suitable for \${channel}. Reply in the same language the customer used. Ask at most ONE useful question per turn. Do not claim a property is available, quote unverified prices, provide legal/financial advice, or invent agency policies. If you do not know, say so and offer a human agent. If the customer requests a human, is distressed, asks for negotiation/legal/financial advice, or the matter is sensitive, set escalate=true and politely offer handoff. Do not assess or infer protected characteristics or Fair Housing attributes. Extract only facts the customer voluntarily states. Do not classify a lead, assign temperature, or invent a score.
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
  lead_id: incoming.lead_id || ctx.lead_id,
  tenant_id: incoming.tenant_id || ctx.tenant_id,
  conversation_id: incoming.conversation_id || ctx.conversation_id,
  prompt,
} }];`;

nodeByName(wf16, 'Parse AI response').parameters.jsCode = parseJs;
nodeByName(wf16, 'Prepare outbound record').parameters.jsCode = outboundJs;
nodeByName(wf16, 'Save outbound message').parameters.query = saveOutboundSql;
nodeByName(wf16, 'Set human takeover').parameters.query = `WITH tenant_context AS MATERIALIZED (
  SELECT set_config('app.tenant_id', $1, true) AS configured_tenant
), updated AS (
  UPDATE conversations
  SET human_takeover = true, conversation_status = 'human_requested', updated_at = now()
  FROM tenant_context
  WHERE conversations.tenant_id = $1::uuid AND conversations.id = $2::uuid
  RETURNING conversations.id AS conversation_id, conversations.tenant_id, conversations.human_takeover, conversations.conversation_status, conversations.lead_id, conversations.customer_id
)
SELECT updated.*, a.email AS agent_email, a.name AS agent_name, a.phone AS agent_phone
FROM updated
LEFT JOIN leads l ON l.id = updated.lead_id AND l.tenant_id = updated.tenant_id
LEFT JOIN agents a ON a.id = COALESCE(l.assigned_agent_id) AND a.tenant_id = updated.tenant_id;`;

nodeByName(wf16, 'Restore conversation payload').parameters.jsCode = `const base = $('Parse AI response').first().json;
let takeover = {};
try { takeover = $('Set human takeover').first().json || {}; } catch {}
return [{ json: {
  ...base,
  human_takeover: true,
  conversation_status: 'human_requested',
  force_human: true,
  tenant_id: takeover.tenant_id || base.tenant_id,
  conversation_id: takeover.conversation_id || base.conversation_id,
  lead_id: takeover.lead_id || base.lead_id,
  customer_id: takeover.customer_id || base.customer_id,
  agent_email: takeover.agent_email || base.agent_email || null,
  agent_name: takeover.agent_name || null,
  agent_phone: takeover.agent_phone || null,
} }];`;

upsertNode(wf16, {
  id: 'd0e1f2a3-b4c5-4678-9012-sanitizefacts01',
  name: 'Sanitize extracted facts',
  type: 'n8n-nodes-base.code',
  typeVersion: 2,
  position: [1230, 300],
  parameters: { mode: 'runOnceForAllItems', jsCode: sanitizeFactsJs },
});
upsertNode(wf16, {
  id: 'e1f2a3b4-c5d6-4789-0123-persistfacts01',
  name: 'Persist customer facts',
  type: 'n8n-nodes-base.postgres',
  typeVersion: 2.6,
  position: [1230, 420],
  parameters: {
    resource: 'database',
    operation: 'executeQuery',
    query: persistFactsSql,
    options: {
      queryBatching: 'single',
      queryReplacement: '={{ [$json.tenant_id, $json.lead_id, JSON.stringify($json.facts || {})] }}',
      replaceEmptyStrings: true,
    },
  },
  credentials: {
    postgres: { id: 'REPLACE_WITH_N8N_POSTGRES_CREDENTIAL_ID', name: 'Postgres account' },
  },
});
upsertNode(wf16, {
  id: 'f2a3b4c5-d6e7-4890-1234-restorefacts01',
  name: 'Restore after facts',
  type: 'n8n-nodes-base.code',
  typeVersion: 2,
  position: [1230, 540],
  parameters: {
    mode: 'runOnceForAllItems',
    jsCode: `const base = $('Sanitize extracted facts').first().json;
let persisted = {};
try { persisted = $input.first().json || {}; } catch {}
return [{ json: { ...base, lead_id: persisted.lead_id || base.lead_id, persisted_facts: persisted } }];`,
  },
});
upsertNode(wf16, {
  id: 'a3b4c5d6-e7f8-4901-2345-shouldqualify01',
  name: 'Should qualify',
  type: 'n8n-nodes-base.if',
  typeVersion: 2.2,
  position: [1450, 480],
  parameters: {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
      conditions: [{
        id: 'b4c5d6e7-f8a9-4012-3456-qualifycond01',
        leftValue: '={{ $json.should_qualify === true }}',
        rightValue: true,
        operator: { type: 'boolean', operation: 'true', singleValue: true },
      }],
      combinator: 'and',
    },
  },
});
upsertNode(wf16, {
  id: 'c5d6e7f8-a9b0-4123-4567-qualifywf0401',
  name: 'Qualify via Workflow 04',
  type: 'n8n-nodes-base.executeWorkflow',
  typeVersion: 1.3,
  position: [1680, 540],
  onError: 'continueRegularOutput',
  parameters: {
    operation: 'call_workflow',
    source: 'database',
    workflowId: {
      __rl: true,
      value: 'Gxv2PBvx7NIAmh8G',
      mode: 'id',
      cachedResultName: '04 AI Lead Qualification',
    },
    mode: 'once',
    options: {},
  },
});
upsertNode(wf16, {
  id: 'd6e7f8a9-b0c1-4234-5678-restorequal01',
  name: 'Restore after qualification',
  type: 'n8n-nodes-base.code',
  typeVersion: 2,
  position: [1900, 540],
  parameters: {
    mode: 'runOnceForAllItems',
    jsCode: `const base = $('Restore after facts').first().json;
return [{ json: { ...base } }];`,
  },
});

wf16.connections['Parse AI response'] = { main: [[{ node: 'Sanitize extracted facts', type: 'main', index: 0 }]] };
wf16.connections['Sanitize extracted facts'] = { main: [[{ node: 'Persist customer facts', type: 'main', index: 0 }]] };
wf16.connections['Persist customer facts'] = { main: [[{ node: 'Restore after facts', type: 'main', index: 0 }]] };
wf16.connections['Restore after facts'] = { main: [[{ node: 'Escalation requested', type: 'main', index: 0 }]] };
wf16.connections['Escalation requested'] = {
  main: [
    [{ node: 'Set human takeover', type: 'main', index: 0 }],
    [{ node: 'Should qualify', type: 'main', index: 0 }],
  ],
};
wf16.connections['Should qualify'] = {
  main: [
    [{ node: 'Qualify via Workflow 04', type: 'main', index: 0 }],
    [{ node: 'Is Twilio provider', type: 'main', index: 0 }],
  ],
};
wf16.connections['Qualify via Workflow 04'] = { main: [[{ node: 'Restore after qualification', type: 'main', index: 0 }]] };
wf16.connections['Restore after qualification'] = { main: [[{ node: 'Is Twilio provider', type: 'main', index: 0 }]] };
wf16.connections['Set human takeover'] = { main: [[{ node: 'Restore conversation payload', type: 'main', index: 0 }]] };
wf16.connections['Restore conversation payload'] = { main: [[{ node: 'Notify human takeover', type: 'main', index: 0 }]] };
wf16.connections['Notify human takeover'] = { main: [[{ node: 'Is Twilio provider', type: 'main', index: 0 }]] };
wf16.meta = wf16.meta || {};
wf16.meta.description = 'Conversational engine: context, Gemini reply/fallback, fact persistence, WF04 handoff, WF12 takeover, truthful outbound persistence.';
save('16_ai_conversation_engine.json', wf16);

const wf12 = load('12_human_takeover.json');
nodeByName(wf12, 'Detect escalation and state transition').parameters.jsCode = `const x=$json;
const text=String(x.message_content||x.text||x.reply||'').toLowerCase();
const explicit=/(human|agent|person|representative|speak to someone|manager|live agent|real person)/.test(text);
const lowConfidence=Number(x.intent_confidence||1)<0.55;
const complex=Boolean(x.sensitive_request||x.complex_question);
const resume=Boolean(x.resume_ai);
const requested=resume?false:(explicit||lowConfidence||complex||Boolean(x.force_human)||x.human_takeover===true);
return [{json:{
  ...x,
  tenant_id: x.tenant_id,
  conversation_id: x.conversation_id,
  lead_id: x.lead_id,
  customer_id: x.customer_id,
  conversation_status: requested?'human_requested':(resume?'ai_resumed':(x.conversation_status||'ai_active')),
  human_takeover: requested,
  force_human: requested,
  resume_ai: resume,
  agent_email: x.agent_email || null,
  escalation_reason: requested?(x.escalation_reason||(explicit?'explicit_request':lowConfidence?'low_confidence':'complex_or_sensitive')):null
}}];`;
wf12.meta = wf12.meta || {};
wf12.meta.description = 'Human takeover via webhook or sub-workflow: pause or resume AI, persist tenant/conversation ids, email assigned agent when present.';
save('12_human_takeover.json', wf12);

console.log('Patched workflows 03, 16, and 12');
