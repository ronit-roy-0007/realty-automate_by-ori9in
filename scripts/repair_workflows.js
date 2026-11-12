'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dir = path.join(root, 'workflows');

function load(file) {
  return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
}
function save(file, data) {
  fs.writeFileSync(path.join(dir, file), JSON.stringify(data, null, 2) + '\n');
}

const wf04 = load('04_ai_lead_qualification.json');
for (const node of wf04.nodes || []) {
  if (node.name === 'Deterministic score' && node.parameters?.jsCode) {
    node.parameters.jsCode = fs.readFileSync(path.join(dir, 'code', 'lead_scoring_node.js'), 'utf8');
  }
  if (node.name === 'Persist qualification' && node.parameters?.query) {
    node.parameters.query = `SELECT set_config('app.tenant_id', $1, false);
UPDATE leads SET
  intent_score=$3::integer,
  intent_category=$4,
  intent_confidence=$5::numeric,
  buying_intent=COALESCE($6, buying_intent),
  purchase_timeline=COALESCE($7, purchase_timeline),
  budget_min=COALESCE($8::numeric, budget_min),
  budget_max=COALESCE($9::numeric, budget_max),
  preferred_location=COALESCE($10, preferred_location),
  property_type=COALESCE($11, property_type),
  bedrooms=COALESCE($12::numeric, bedrooms),
  bathrooms=COALESCE($13::numeric, bathrooms),
  financial_readiness=COALESCE($14, financial_readiness),
  decision_readiness=COALESCE($15, decision_readiness),
  scoring_evidence=$16::jsonb,
  unknown_fields=$17::jsonb,
  scoring_version=$18,
  classification_provisional=$19::boolean,
  qualification_status=CASE WHEN $4='PENDING' THEN 'pending_retry' ELSE 'completed' END,
  last_qualified_at=now(),
  updated_at=now()
WHERE tenant_id=$1::uuid AND id=$2::uuid
RETURNING *, id AS lead_id;`;
  }
}
save('04_ai_lead_qualification.json', wf04);

const wf13 = load('13_dashboard_api.json');
wf13.meta = wf13.meta || {};
wf13.meta.description = 'Legacy n8n dashboard webhook. Production dashboard data is served by the Aether Realty API (backend/) so realtors never need to open n8n.';
save('13_dashboard_api.json', wf13);

const wf03 = load('03_messaging_channel_integration.json');
for (const node of wf03.nodes || []) {
  if (node.name === 'Normalize message and opt-out') {
    node.parameters.jsCode = `const incoming = $input.first().json;
const body = incoming.body && typeof incoming.body === 'object' ? incoming.body : incoming;
const metaValue = body.entry?.[0]?.changes?.[0]?.value;
const metaMessage = metaValue?.messages?.[0];
const m = body.message || body.messages?.[0] || metaMessage || body;
const rawFrom = String(m.from || m.From || '');
const rawTo = String(m.to || m.To || metaValue?.metadata?.display_phone_number || '');
const isMeta = Boolean(metaMessage || body.object === 'whatsapp_business_account' || body.provider === 'meta');
const isWa = isMeta || String(m.channel || body.channel || '').toLowerCase()==='whatsapp' || rawFrom.startsWith('whatsapp:') || rawTo.startsWith('whatsapp:');
const phone = v => String(v || '').replace(/^whatsapp:/i,'').replace(/[^0-9+]/g,'').replace(/^00/,'+');
const text = String(m.text?.body || m.body || m.Body || m.text || '');
const optOut = /^(stop|stopall|unsubscribe|cancel|end|quit|arret|alto)$/i.test(text.trim());
const provider = isMeta ? 'meta' : String(body.provider || 'twilio').toLowerCase();
const channel = isWa ? 'whatsapp' : (m.channel || body.channel || 'sms');
const eventId = body.event_id || body.MessageSid || m.id || m.external_message_id || null;
return [{json:{provider,event_id:eventId,event_type:optOut?'opt_out':'inbound_message',provider_account_id:body.provider_account_id || metaValue?.metadata?.phone_number_id || body.phone_number_id || body.To || body.to || rawTo,message:{external_message_id:m.external_message_id || body.MessageSid || m.id || eventId,conversation_id:m.conversation_id || body.conversation_id || null,from:phone(rawFrom),to:phone(rawTo),channel,body:text,delivery_status:'received',opt_in:m.opt_in ?? body.opt_in ?? null},received_at:new Date().toISOString()}}];`;
  }
  if (node.name === 'Resolve provider tenant') {
    node.parameters.query = `SELECT ti.tenant_id, $2::jsonb AS payload
FROM tenant_integrations ti
WHERE ti.provider IN ($1, CASE WHEN $1='meta' THEN 'whatsapp' ELSE $1 END)
  AND ti.status='active'
  AND (ti.external_account_id=$3 OR ti.external_account_id IS NULL)
ORDER BY (ti.external_account_id=$3) DESC NULLS LAST
LIMIT 1;`;
  }
  if (node.name === 'Conversation and qualification' || node.name === 'AI Conversation Engine') {
    node.name = 'AI Conversation Engine';
    node.parameters = node.parameters || {};
    node.parameters.workflowId = {
      __rl: true,
      value: '16 AI Conversation Engine',
      mode: 'list',
      cachedResultName: '16 AI Conversation Engine',
    };
  }
}
if (wf03.connections['Conversation and qualification']) {
  wf03.connections['AI Conversation Engine'] = wf03.connections['Conversation and qualification'];
  delete wf03.connections['Conversation and qualification'];
}
save('03_messaging_channel_integration.json', wf03);

console.log('Patched workflows 03, 04 and 13');
