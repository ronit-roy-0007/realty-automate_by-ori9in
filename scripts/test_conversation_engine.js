'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const {
  sanitizeCustomerFacts,
  mergeCustomerFacts,
  shouldHandoffQualification,
  persistCustomerFacts,
} = require('../backend/src/services/customerFacts');
const {
  expandMetaEnvelope,
  normalizeMessagingEvents,
  detectHumanRequest,
  parseConversationModelText,
  outboundDeliveryFromProviderResponse,
} = require('../backend/src/services/metaWebhook');
const { parseModelJson, shouldFallback, shouldRetry } = require('../backend/src/services/gemini');
const { resolveGenerationModels } = require('../backend/src/services/geminiModels');
const { calculateLeadScore, normalizeIntent } = require('../backend/src/scoring');

const ROOT = path.resolve(__dirname, '..');
const wf = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', file), 'utf8'));

const wf03 = wf('03_messaging_channel_integration.json');
const wf16 = wf('16_ai_conversation_engine.json');
const wf04 = wf('04_ai_lead_qualification.json');

function node(workflow, name) {
  const found = workflow.nodes.find((n) => n.name === name);
  assert.ok(found, `missing node ${name}`);
  return found;
}

assert.equal(wf03.id, 'STWXoBv2ythnV487');
assert.equal(wf16.id, 'AiConvEngine16Aether01');
assert.equal(wf04.id, 'Gxv2PBvx7NIAmh8G');

const persist = node(wf03, 'Persist inbound message').parameters.query;
assert.match(persist, /INSERT INTO customers/);
assert.match(persist, /ON CONFLICT \(tenant_id, normalized_phone\)/);
assert.match(persist, /INSERT INTO leads/);
assert.match(persist, /intent_category/);
assert.match(persist, /PENDING/);
assert.match(persist, /opted_out/);
assert.match(persist, /webhook_events/);
assert.match(persist, /processing_status = 'duplicate'/);
assert.match(persist, /IS DISTINCT FROM 'delivery_status'/);
assert.match(persist, /unread_count/);

const engineRef = node(wf03, 'AI Conversation Engine').parameters.workflowId;
assert.equal(engineRef.value, 'AiConvEngine16Aether01');
assert.equal(node(wf03, 'AI Conversation Engine').parameters.mode, 'each');

assert.ok(wf03.nodes.some((n) => n.name === 'Bind tenant context'));
assert.ok(wf03.connections['Bind tenant context']);

const geminiUrl = node(wf16, 'Gemini conversation response').parameters.url;
assert.match(geminiUrl, /generativelanguage\.googleapis\.com/);
assert.match(geminiUrl, /GEMINI_MODEL/);
assert.doesNotMatch(geminiUrl, /gemini-2\.5-flash/);
assert.doesNotMatch(geminiUrl, /gemini-3\.8-flash/);
assert.equal(node(wf16, 'Gemini conversation response').onError, 'continueErrorOutput');

const geminiFallback16 = node(wf16, 'Gemini fallback conversation').parameters.url;
assert.match(geminiFallback16, /GEMINI_FALLBACK_MODEL/);
assert.doesNotMatch(geminiFallback16, /gemini-2\.5-flash/);
assert.equal(wf16.connections['Gemini conversation response'].main[1][0].node, 'Has Gemini fallback model');
assert.equal(wf16.connections['Has Gemini fallback model'].main[0][0].node, 'Gemini fallback conversation');
assert.equal(wf16.connections['Has Gemini fallback model'].main[1][0].node, 'Parse AI response');
assert.equal(wf16.connections['Gemini fallback conversation'].main[0][0].node, 'Parse AI response');

const notify = node(wf16, 'Notify human takeover');
assert.equal(notify.parameters.workflowId.value, 'RKuXHPStaxNTvnQw');
assert.equal(wf16.connections['Set human takeover'].main[0][0].node, 'Restore conversation payload');
assert.equal(wf16.connections['Restore conversation payload'].main[0][0].node, 'Notify human takeover');
assert.equal(wf16.connections['Notify human takeover'].main[0][0].node, 'Is Twilio provider');

const wf12 = wf('12_human_takeover.json');
assert.equal(wf12.id, 'RKuXHPStaxNTvnQw');
assert.ok(wf12.nodes.some((n) => n.name === 'When called by another workflow'));
assert.equal(wf12.connections['When called by another workflow'].main[0][0].node, 'Detect escalation and state transition');
assert.ok(wf12.nodes.some((n) => n.name === 'Has agent email'));
assert.equal(wf12.connections['Pause AI and notify agent'].main[0][0].node, 'Has agent email');
assert.equal(wf12.connections['Has agent email'].main[0][0].node, 'Notify assigned agent');
assert.match(node(wf12, 'Pause AI and notify agent').parameters.query, /agent_email/);

const normalize = node(wf03, 'Normalize message and opt-out').parameters.jsCode;
assert.match(normalize, /whatsapp_business_account/);
assert.match(normalize, /expandMeta/);
assert.match(normalize, /delivery_status/);
assert.match(normalize, /button_reply/);

assert.ok(wf03.nodes.some((n) => n.name === 'Should run AI'));
assert.equal(wf03.connections['Persist inbound message'].main[0][0].node, 'Should run AI');
assert.equal(wf03.connections['Should run AI'].main[0][0].node, 'AI Conversation Engine');
assert.equal(wf03.connections['Should run AI'].main[1][0].node, 'Acknowledge message');

const prompt = node(wf16, 'Prepare conversation prompt').parameters.jsCode;
assert.match(prompt, /customer_phone/);
assert.match(prompt, /message_content/);
assert.match(prompt, /Do not classify/);
assert.match(prompt, /same language/);
assert.match(JSON.stringify(node(wf16, 'Check duplicate and takeover').parameters), /inbound_message/);
assert.match(JSON.stringify(node(wf03, 'Should run AI').parameters), /inbound_message/);

const parse = node(wf16, 'Parse AI response').parameters.jsCode;
assert.match(parse, /fallback_message/);
assert.match(parse, /empty_gemini_response/);

const twilio = node(wf16, 'Send via Twilio').parameters.bodyParameters.parameters;
assert.ok(twilio.some((p) => p.name === 'From'));
assert.ok(twilio.some((p) => p.name === 'To'));
assert.ok(twilio.some((p) => p.name === 'Body'));

const meta = node(wf16, 'Send via Meta Cloud API').parameters;
assert.match(meta.url, /graph\.facebook\.com/);
assert.match(JSON.stringify(meta.headerParameters), /META_WHATSAPP_ACCESS_TOKEN/);

assert.ok(wf16.connections['Restore conversation payload']);
assert.equal(wf16.connections['Parse AI response'].main[0][0].node, 'Sanitize extracted facts');
assert.equal(wf16.connections['Sanitize extracted facts'].main[0][0].node, 'Persist customer facts');
assert.equal(wf16.connections['Persist customer facts'].main[0][0].node, 'Restore after facts');
assert.equal(wf16.connections['Restore after facts'].main[0][0].node, 'Escalation requested');
assert.equal(wf16.connections['Escalation requested'].main[1][0].node, 'Should qualify');
assert.equal(wf16.connections['Should qualify'].main[0][0].node, 'Qualify via Workflow 04');
assert.equal(wf16.connections['Should qualify'].main[1][0].node, 'Is Twilio provider');
assert.equal(node(wf16, 'Qualify via Workflow 04').parameters.workflowId.value, 'Gxv2PBvx7NIAmh8G');

const factsSql = node(wf16, 'Persist customer facts').parameters.query;
assert.match(factsSql, /COALESCE/);
assert.match(factsSql, /buying_intent/);
assert.match(factsSql, /preferred_location/);
assert.doesNotMatch(factsSql, /lead_temperature/);
assert.doesNotMatch(factsSql, /intent_score/);

const prepareOut = node(wf16, 'Prepare outbound record').parameters.jsCode;
assert.match(prepareOut, /send_failed/);
assert.match(prepareOut, /deliveryStatus/);
assert.match(prepareOut, /providerId \? 'sent' : 'failed'/);

const outbound = node(wf16, 'Save outbound message').parameters.query;
assert.match(outbound, /direction, channel, message_content/);
assert.match(outbound, /'outbound'/);

const geminiPrimary = node(wf04, 'Gemini structured extraction').parameters.url;
assert.match(geminiPrimary, /GEMINI_MODEL/);
assert.doesNotMatch(geminiPrimary, /gemini-2\.5-flash/);
const geminiFallback = node(wf04, 'Gemini fallback extraction').parameters.url;
assert.match(geminiFallback, /GEMINI_FALLBACK_MODEL/);
assert.doesNotMatch(geminiFallback, /gemini-2\.0-flash/);

assert.ok(wf04.nodes.some((n) => n.name === 'Is PENDING'));
assert.equal(wf04.connections['Is PENDING'].main[0].length, 0);
assert.equal(wf04.connections['Is PENDING'].main[1][0].node, 'Route COLD to engagement');

const scoreJs = node(wf04, 'Deterministic score').parameters.jsCode;
assert.match(scoreJs, /PENDING/);
assert.match(scoreJs, /qualification_failed/);

const followup = wf('11_followup_scheduler.json');
const gate = node(followup, 'Apply consent quiet-hours and idempotency gates').parameters.jsCode;
assert.match(gate, /consent_state/);
assert.match(gate, /opted_out_at/);
assert.match(gate, /STOP/);

const sendUrl = node(followup, 'Provider send adapter').parameters.url;
assert.match(String(sendUrl), /MESSAGE_PROVIDER_URL|webhooks\/followup-send/);

async function runCoverageVerification() {
  // ============================================================================
  // PHASE 2: Comprehensive 15-Point Conversation Engine & Workflow Verification
  // ============================================================================

  // 1. Valid Gemini structured response
  {
    const validJson = JSON.stringify({
      reply: 'I can assist you with homes in Austin.',
      facts: { buying_intent: 'buy', preferred_location: 'Austin', bedrooms: 3 },
      escalate: false,
    });
    const parsed = parseModelJson(validJson);
    assert.ok(parsed);
    assert.equal(parsed.reply, 'I can assist you with homes in Austin.');
    assert.equal(parsed.facts.buying_intent, 'buy');
    assert.equal(parsed.escalate, false);

    const helperParsed = parseConversationModelText(validJson);
    assert.deepEqual(helperParsed, parsed);
  }

  // 2. Markdown-wrapped JSON response
  {
    const markdownWrapped = '```json\n{\n  "reply": "Looking for condos?",\n  "facts": { "property_type": "condo" },\n  "escalate": false\n}\n```';
    const parsed = parseModelJson(markdownWrapped);
    assert.ok(parsed);
    assert.equal(parsed.reply, 'Looking for condos?');
    assert.equal(parsed.facts.property_type, 'condo');

    const helperParsed = parseConversationModelText(markdownWrapped);
    assert.ok(helperParsed);
    assert.equal(helperParsed.reply, 'Looking for condos?');
  }

  // 3. Invalid/empty Gemini response
  {
    assert.equal(parseModelJson(''), null);
    assert.equal(parseModelJson('   '), null);
    assert.equal(parseModelJson('Not a JSON object'), null);
    assert.equal(parseConversationModelText(''), null);
    assert.equal(parseConversationModelText('Plain text error'), null);

    // Test WF16 Parse AI response fallback behavior on empty / invalid input
    const parseNodeCode = node(wf16, 'Parse AI response').parameters.jsCode;
    const context = {
      $input: { first: () => ({ json: { candidates: [] } }) },
      $: () => ({
        first: () => ({
          json: {
            configuration: { fallback_message: 'Custom fallback message.' },
            channel: 'sms',
          },
        }),
      }),
    };
    const script = new vm.Script('(function() {\n' + parseNodeCode + '\n})()');
    const result = script.runInNewContext(context);
    assert.ok(result && result[0] && result[0].json);
    assert.equal(result[0].json.reply, 'Custom fallback message.');
    assert.equal(result[0].json.escalate, true);
    assert.equal(result[0].json.escalation_reason, 'empty_gemini_response');
    assert.equal(Object.keys(result[0].json.facts).length, 0);
  }

  // 4. Gemini fallback success and failure
  {
    assert.equal(shouldFallback(503, 'GEMINI_HTTP'), true);
    assert.equal(shouldFallback(429, 'GEMINI_QUOTA'), true);
    assert.equal(shouldFallback(undefined, 'GEMINI_EMPTY'), true);
    assert.equal(shouldFallback(undefined, 'GEMINI_PARSE'), true);
    assert.equal(shouldFallback(401, 'GEMINI_AUTH'), false);
    assert.equal(shouldFallback(403, 'GEMINI_AUTH'), false);

    // WF16 graph connection verification:
    const geminiErrorTarget = wf16.connections['Gemini conversation response'].main[1][0].node;
    assert.equal(geminiErrorTarget, 'Has Gemini fallback model');
    const fallbackModelYes = wf16.connections['Has Gemini fallback model'].main[0][0].node;
    assert.equal(fallbackModelYes, 'Gemini fallback conversation');
    const fallbackModelNo = wf16.connections['Has Gemini fallback model'].main[1][0].node;
    assert.equal(fallbackModelNo, 'Parse AI response');
    const fallbackOnError = wf16.connections['Gemini fallback conversation'].main[1][0].node;
    assert.equal(fallbackOnError, 'Parse AI response');
  }

  // 5. Customer facts persistence
  {
    const sanitized = sanitizeCustomerFacts({
      buying_intent: 'buy',
      budget_min: 300000,
      budget_max: 450000,
      preferred_location: 'Austin',
      property_type: 'single_family',
      bedrooms: 3,
      bathrooms: 2,
      purchase_timeline: 'within_30_days',
    });
    assert.equal(sanitized.buying_intent, 'buy');
    assert.equal(sanitized.lead_intent, 'BUY');
    assert.equal(sanitized.budget_min, 300000);
    assert.equal(sanitized.budget_max, 450000);
    assert.equal(sanitized.preferred_location, 'Austin');
    assert.equal(sanitized.property_type, 'single_family');
    assert.equal(sanitized.bedrooms, 3);
    assert.equal(sanitized.bathrooms, 2);
    assert.equal(sanitized.purchase_timeline, 'within_30_days');

    let executedSql = '';
    let queryParams = [];
    const fakeClient = {
      async query(sql, params) {
        executedSql = sql;
        queryParams = params;
        if (/SELECT/.test(sql)) {
          return { rows: [{ id: 'lead-123', tenant_id: 'tenant-abc', buying_intent: 'buy', budget_min: 300000, qualification_status: 'pending' }] };
        }
        return { rows: [{ id: params[1], tenant_id: params[0], ...sanitized }] };
      },
    };
    await persistCustomerFacts(fakeClient, 'tenant-abc', 'lead-123', sanitized);
    assert.match(executedSql, /UPDATE leads SET/);
    assert.equal(queryParams[0], 'tenant-abc');
    assert.equal(queryParams[1], 'lead-123');
  }

  // 6. Null/empty values never overwrite existing lead facts
  {
    const existing = {
      buying_intent: 'buy',
      lead_intent: 'BUY',
      budget_min: 350000,
      budget_max: 500000,
      preferred_location: 'Dallas',
      property_type: 'townhome',
      bedrooms: 3,
      purchase_timeline: '3_to_6_months',
    };
    const emptyIncoming = {
      buying_intent: null,
      budget_min: '',
      budget_max: undefined,
      preferred_location: 'unknown',
      property_type: null,
      bedrooms: 'null',
      purchase_timeline: '',
    };
    const merged = mergeCustomerFacts(existing, emptyIncoming);
    assert.equal(merged.buying_intent, 'buy');
    assert.equal(merged.lead_intent, 'BUY');
    assert.equal(merged.budget_min, 350000);
    assert.equal(merged.budget_max, 500000);
    assert.equal(merged.preferred_location, 'Dallas');
    assert.equal(merged.property_type, 'townhome');
    assert.equal(merged.bedrooms, 3);
    assert.equal(merged.purchase_timeline, '3_to_6_months');

    // Also check WF16 Persist customer facts SQL uses COALESCE
    const wf16FactsSql = node(wf16, 'Persist customer facts').parameters.query;
    assert.match(wf16FactsSql, /budget_min = COALESCE\(NULLIF\(facts\.v->>'budget_min', ''\)::numeric, budget_min\)/);
    assert.match(wf16FactsSql, /preferred_location = COALESCE\(NULLIF\(facts\.v->>'preferred_location', ''\), preferred_location\)/);
  }

  // 7. Invalid budget ranges rejected
  {
    const inverted = sanitizeCustomerFacts({ budget_min: 500000, budget_max: 200000 });
    assert.equal(inverted.budget_min, undefined);
    assert.equal(inverted.budget_max, undefined);

    const negative = sanitizeCustomerFacts({ budget_min: -10000 });
    assert.equal(negative.budget_min, undefined);

    const nonNumeric = sanitizeCustomerFacts({ budget_min: 'high', budget_max: 'unlimited' });
    assert.equal(nonNumeric.budget_min, undefined);
    assert.equal(nonNumeric.budget_max, undefined);

    const currency = sanitizeCustomerFacts({ budget_min: '$350,000', budget_max: '$450,000' });
    assert.equal(currency.budget_min, 350000);
    assert.equal(currency.budget_max, 450000);
  }

  // 8. Invalid property/timeline values rejected
  {
    const invalidTimeline = sanitizeCustomerFacts({ purchase_timeline: 'some_day_in_the_future' });
    assert.equal(invalidTimeline.purchase_timeline, undefined);

    const scriptProperty = sanitizeCustomerFacts({ property_type: '<script>alert(1)</script>' });
    assert.equal(scriptProperty.property_type, undefined);

    const aliases = sanitizeCustomerFacts({
      purchase_timeline: 'asap',
      property_type: 'house',
    });
    assert.equal(aliases.purchase_timeline, 'within_30_days');
    assert.equal(aliases.property_type, 'single_family');
  }

  // 9. Tenant-scoped lead updates
  {
    const checkTenantIsolationSql = (sql, label) => {
      assert.match(sql, /tenant_id\s*=\s*\$1/i, `${label} must filter by tenant_id = $1`);
      assert.match(sql, /set_config\('app\.tenant_id'/i, `${label} must set app.tenant_id config`);
    };
    checkTenantIsolationSql(node(wf16, 'Persist customer facts').parameters.query, 'WF16 Persist customer facts');
    checkTenantIsolationSql(node(wf04, 'Persist qualification').parameters.query, 'WF04 Persist qualification');
    checkTenantIsolationSql(node(wf12, 'Pause AI and notify agent').parameters.query, 'WF12 Pause AI and notify agent');
    checkTenantIsolationSql(node(wf03, 'Persist inbound message').parameters.query, 'WF03 Persist inbound message');
  }

  // 10. Qualification handoff only when enough valid facts exist
  {
    const sparse = { lead_intent: 'BUY', preferred_location: 'Dallas' };
    assert.equal(shouldHandoffQualification(sparse, { qualification_status: 'pending' }), false);

    const rich = {
      lead_intent: 'BUY',
      preferred_location: 'Austin',
      property_type: 'condo',
      budget_min: 300000,
      bedrooms: 2,
    };
    assert.equal(shouldHandoffQualification(rich, { qualification_status: 'pending' }), true);
    assert.equal(shouldHandoffQualification(rich, { qualification_status: 'completed' }), false);

    const sanitizeNodeCode = node(wf16, 'Sanitize extracted facts').parameters.jsCode;
    const runSanitize = (factsObj, baseOverrides = {}) => {
      const ctx = {
        $input: { first: () => ({ json: {} }) },
        $: () => ({
          first: () => ({
            json: {
              lead_id: 'lead-test-1',
              facts: factsObj,
              human_takeover: false,
              escalate: false,
              ...baseOverrides,
            },
          }),
        }),
      };
      return new vm.Script('(function() {\n' + sanitizeNodeCode + '\n})()').runInNewContext(ctx)[0].json;
    };

    const sparseOut = runSanitize({ preferred_location: 'Dallas' });
    assert.equal(sparseOut.should_qualify, false);

    const richOut = runSanitize({
      buying_intent: 'buy',
      preferred_location: 'Austin',
      property_type: 'condo',
      budget_min: 300000,
    });
    assert.equal(richOut.should_qualify, true);
  }

  // 11. Qualification is not triggered during human takeover
  {
    const rich = {
      lead_intent: 'BUY',
      preferred_location: 'Austin',
      property_type: 'condo',
      budget_min: 300000,
      bedrooms: 2,
    };
    assert.equal(shouldHandoffQualification(rich, { qualification_status: 'pending' }, { escalate: true }), false);
    assert.equal(shouldHandoffQualification(rich, { qualification_status: 'pending' }, { humanTakeover: true }), false);
    assert.equal(shouldHandoffQualification(rich, { qualification_status: 'pending', human_takeover: true }), false);

    const sanitizeNodeCode = node(wf16, 'Sanitize extracted facts').parameters.jsCode;
    const ctx = {
      $input: { first: () => ({ json: {} }) },
      $: () => ({
        first: () => ({
          json: {
            lead_id: 'lead-1',
            facts: { buying_intent: 'buy', preferred_location: 'Austin', property_type: 'condo', budget_min: 300000 },
            human_takeover: true,
            escalate: false,
          },
        }),
      }),
    };
    const res = new vm.Script('(function() {\n' + sanitizeNodeCode + '\n})()').runInNewContext(ctx)[0].json;
    assert.equal(res.should_qualify, false);
  }

  // 12. Meta multiple entries/messages/statuses
  {
    const metaMultiPayload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'ENTRY_1',
          changes: [{
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '12145550100', phone_number_id: 'PHONE_1' },
              contacts: [{ profile: { name: 'Jordan' }, wa_id: '15125550199' }],
              messages: [
                { from: '15125550199', id: 'wamid.msg1', timestamp: '1730000010', type: 'text', text: { body: 'Looking to buy a house in Plano' } },
                { from: '15125550199', id: 'wamid.msg2', timestamp: '1730000011', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'btn_yes', title: 'Yes, 3+ beds' } } },
              ],
            },
          }],
        },
        {
          id: 'ENTRY_2',
          changes: [{
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '12145550100', phone_number_id: 'PHONE_1' },
              statuses: [
                { id: 'wamid.out1', status: 'delivered', timestamp: '1730000012', recipient_id: '15125550199' },
                { id: 'wamid.out1', status: 'read', timestamp: '1730000013', recipient_id: '15125550199' },
              ],
            },
          }],
        },
      ],
    };

    const expanded = expandMetaEnvelope(metaMultiPayload);
    assert.equal(expanded.length, 4);

    assert.equal(expanded[0].event_type, 'inbound_message');
    assert.equal(expanded[0].creates_customer, true);
    assert.equal(expanded[0].message.body, 'Looking to buy a house in Plano');
    assert.equal(expanded[1].event_type, 'inbound_message');
    assert.equal(expanded[1].creates_customer, true);
    assert.equal(expanded[1].message.body, 'Yes, 3+ beds');

    assert.equal(expanded[2].event_type, 'delivery_status');
    assert.equal(expanded[2].creates_customer, false);
    assert.equal(expanded[2].delivery_status, 'delivered');
    assert.equal(expanded[3].event_type, 'delivery_status');
    assert.equal(expanded[3].creates_customer, false);
    assert.equal(expanded[3].delivery_status, 'read');
  }

  // 13. Duplicate inbound event handling
  {
    const wf03PersistSql = node(wf03, 'Persist inbound message').parameters.query;
    assert.match(wf03PersistSql, /ON CONFLICT \(tenant_id, provider, external_event_id\)/);
    assert.match(wf03PersistSql, /DO UPDATE SET processing_status = 'duplicate'/);
    assert.match(wf03PersistSql, /evt\.processing_status IS DISTINCT FROM 'duplicate'/);

    const shouldRunAiCondition = node(wf03, 'Should run AI').parameters.conditions.conditions[0].leftValue;
    assert.match(shouldRunAiCondition, /is_new_message === true/);
    assert.match(shouldRunAiCondition, /event_type === 'inbound_message'/);
    assert.match(shouldRunAiCondition, /human_takeover !== true/);

    const wf16CheckCondition = node(wf16, 'Check duplicate and takeover').parameters.conditions.conditions[0].leftValue;
    assert.match(wf16CheckCondition, /is_new_message === true/);
  }

  // 14. Failed provider sends never become delivered
  {
    const twilioSuccess = outboundDeliveryFromProviderResponse({ sid: 'SM_SUCCESS_123' });
    assert.equal(twilioSuccess.delivery_status, 'sent');
    assert.equal(twilioSuccess.send_failed, false);
    assert.equal(twilioSuccess.provider_message_id, 'SM_SUCCESS_123');

    const twilioError = outboundDeliveryFromProviderResponse({
      status: 400,
      message: 'To number is unroutable',
      code: 21211,
    });
    assert.equal(twilioError.delivery_status, 'failed');
    assert.equal(twilioError.send_failed, true);
    assert.equal(twilioError.provider_message_id, null);

    const metaError = outboundDeliveryFromProviderResponse({
      error: { message: 'OAuthException', type: 'OAuthException', code: 190 },
    });
    assert.equal(metaError.delivery_status, 'failed');
    assert.equal(metaError.send_failed, true);

    const prepOutCode = node(wf16, 'Prepare outbound record').parameters.jsCode;
    const runPrepOut = (providerResp) => {
      const ctx = {
        $input: { first: () => ({ json: providerResp }) },
        $: () => ({ first: () => ({ json: { event_id: 'evt-test-1', channel: 'sms' } }) }),
      };
      return new vm.Script('(function() {\n' + prepOutCode + '\n})()').runInNewContext(ctx)[0].json;
    };

    const outFailed = runPrepOut({ error: 'Transport error', status: 502 });
    assert.equal(outFailed.delivery_status, 'failed');
    assert.equal(outFailed.send_failed, true);

    const outSuccess = runPrepOut({ sid: 'SM999' });
    assert.equal(outSuccess.delivery_status, 'sent');
    assert.equal(outSuccess.send_failed, false);
  }

  // 15. Human escalation and takeover routing
  {
    assert.equal(detectHumanRequest('I want to speak with an agent please'), true);
    assert.equal(detectHumanRequest('Can I talk to a human?'), true);
    assert.equal(detectHumanRequest('Transfer me to a representative'), true);
    assert.equal(detectHumanRequest('I need a manager immediately'), true);
    assert.equal(detectHumanRequest('Tell me about 4 bedroom houses in Frisco'), false);

    assert.equal(wf16.connections['Escalation requested'].main[0][0].node, 'Set human takeover');
    assert.equal(wf16.connections['Set human takeover'].main[0][0].node, 'Restore conversation payload');
    assert.equal(wf16.connections['Restore conversation payload'].main[0][0].node, 'Notify human takeover');

    const wf12DetectCode = node(wf12, 'Detect escalation and state transition').parameters.jsCode;
    const runWf12Detect = (jsonInput) => {
      const ctx = { $json: jsonInput };
      return new vm.Script('(function() {\n' + wf12DetectCode + '\n})()').runInNewContext(ctx)[0].json;
    };
    const escalated = runWf12Detect({ message_content: 'I need to speak to a live person right now' });
    assert.equal(escalated.human_takeover, true);
    assert.equal(escalated.escalation_reason, 'explicit_request');
  }

  // Deterministic scoring invariant: Gemini never assigns final lead scores or lead temperature
  {
    const wf04ScoreJs = node(wf04, 'Deterministic score').parameters.jsCode;
    assert.match(wf04ScoreJs, /raw_score:\s*raw/);
    assert.match(wf04ScoreJs, /intent_score:\s*score/);
    assert.match(wf04ScoreJs, /intent_category:\s*category/);

    const factsWithScore = sanitizeCustomerFacts({
      buying_intent: 'buy',
      lead_score: 100,
      intent_score: 95,
      lead_temperature: 'HOT',
    });
    assert.equal(factsWithScore.lead_score, undefined);
    assert.equal(factsWithScore.intent_score, undefined);
    assert.equal(factsWithScore.lead_temperature, undefined);
  }

  console.log('Conversation engine and workflow interconnection tests passed (15-point verification complete)');
}

runCoverageVerification().catch((err) => {
  console.error('Conversation engine verification failed:', err);
  process.exit(1);
});
