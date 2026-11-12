'use strict';

const { scoreLead, mergeFacts, normalizeIntent } = require('../scoring');
const { generateJson } = require('./gemini');
const { extractDeterministicFacts, mergeCustomerFacts } = require('./customerFacts');

const EXTRACTION_INSTRUCTIONS = `Extract only facts the customer voluntarily stated. Never infer protected characteristics, housing eligibility, income, ethnicity, religion, family status, disability, age, sex, national origin, or proxies.
Return JSON with keys:
lead_intent (BUY|SELL|RENT|RENT_OUT|INVEST|UNKNOWN|null),
buying_intent (buy|sell|rent|rent_out|invest|property_inquiry|general_inquiry|null),
timeline (within_30_days|31_to_90_days|3_to_6_months|6_to_12_months|over_12_months|undecided|null),
budget_min, budget_max,
preferred_location, property_type, bedrooms, bathrooms,
financial_readiness (preapproved|proof_of_funds|cash_ready|planning_financing|null),
decision_readiness (ready_for_viewing|ready_for_consultation|actively_comparing|researching|null),
estimated_value, expected_selling_price, property_condition (excellent|good|fair|needs_work|null),
ownership_readiness (ready_to_list|owner_occupied|vacant|tenant_occupied|considering|null),
expected_rent, availability_date, lease_duration, move_in_date,
investment_strategy (buy_and_hold|fix_and_flip|brrrr|short_term_rental|development|1031_exchange|null),
investment_horizon, investment_objectives,
known_facts[], unknown_fields[], evidence[], confidence (0-1), needs_human_review (boolean).
Use null for unknown values. Do not classify temperature or score the lead.
Map "I want to sell my house" to lead_intent=SELL, "looking to rent" to RENT, "landlord / list my rental" to RENT_OUT, "invest / cash flow / 1031" to INVEST, "buy a home" to BUY.`;

const INTENT_FOCUS = {
  BUY: ['buyer', 'buy', 'purchase', 'first_time_buyer'],
  SELL: ['seller', 'listing', 'sell', 'list'],
  RENT: ['rental', 'tenant', 'lease', 'rent'],
  RENT_OUT: ['property_management', 'landlord', 'rent_out', 'leasing'],
  INVEST: ['investment', 'investor', '1031', 'flip'],
};

async function extractAndScore({ transcript, existingFacts, apiKey, model, fallbackModel }) {
  let extracted = {};
  let failed = false;
  let errorMessage = null;
  const deterministic = extractDeterministicFacts(transcript, existingFacts);
  try {
    extracted = await generateJson({
      apiKey,
      model,
      fallbackModel,
      temperature: 0.1,
      prompt: `${EXTRACTION_INSTRUCTIONS}\nExisting known facts: ${JSON.stringify(existingFacts || {})}\nCustomer text: ${transcript || ''}`,
    });
  } catch (error) {
    failed = true;
    errorMessage = String(error.message || error).slice(0, 500);
    extracted = deterministic;
  }
  const combinedExtracted = mergeCustomerFacts(extracted, deterministic);
  const merged = mergeFacts(existingFacts, combinedExtracted);
  if (!merged.lead_intent || merged.lead_intent === 'UNKNOWN') {
    merged.lead_intent = existingFacts?.lead_intent || normalizeIntent(merged.buying_intent);
  }
  const isFailed = failed && !Object.keys(deterministic).length;
  const scored = scoreLead(merged, { qualificationFailed: isFailed });
  merged.lead_intent = scored.lead_intent;
  return { extracted: combinedExtracted, merged, scored, failed: isFailed, errorMessage };
}

async function persistQualification(client, tenantId, leadId, scored, merged, status, errorMessage = null, reason = null) {
  const previous = await client.query(
    'SELECT intent_score, intent_category, lead_intent, lead_temperature FROM leads WHERE tenant_id=$1 AND id=$2',
    [tenantId, leadId],
  );
  const { rows } = await client.query(
    `UPDATE leads SET
       intent_score=$3, intent_category=$4, intent_confidence=$5,
       lead_intent=$6, lead_temperature=$7, qualification_progress=$8,
       buying_intent=$9, purchase_timeline=$10, budget_min=$11, budget_max=$12,
       preferred_location=$13, property_type=$14, bedrooms=$15, bathrooms=$16,
       financial_readiness=$17, decision_readiness=$18,
       estimated_value=$19, expected_selling_price=$20, property_condition=$21,
       ownership_readiness=$22, expected_rent=$23, availability_date=$24,
       lease_duration=$25, move_in_date=$26, investment_strategy=$27,
       investment_horizon=$28, investment_objectives=$29,
       scoring_evidence=$30::jsonb, unknown_fields=$31::jsonb, scoring_version=$32,
       classification_provisional=$33, last_qualified_at=now(), updated_at=now(),
       qualification_status=$34, qualification_error=$35, qualification_attempts=qualification_attempts+1
     WHERE tenant_id=$1 AND id=$2
     RETURNING *`,
    [
      tenantId, leadId, scored.intent_score, scored.lead_temperature, scored.intent_confidence,
      scored.lead_intent, scored.lead_temperature, scored.qualification_progress,
      merged.buying_intent || merged.lead_intent || null, merged.timeline || null, merged.budget_min || null, merged.budget_max || null,
      merged.preferred_location || null, merged.property_type || null, merged.bedrooms || null, merged.bathrooms || null,
      merged.financial_readiness || null, merged.decision_readiness || null,
      merged.estimated_value || null, merged.expected_selling_price || null, merged.property_condition || null,
      merged.ownership_readiness || null, merged.expected_rent || null, merged.availability_date || null,
      merged.lease_duration || null, merged.move_in_date || null, merged.investment_strategy || null,
      merged.investment_horizon || null, merged.investment_objectives || null,
      JSON.stringify(scored.scoring_evidence || []), JSON.stringify(scored.unknown_fields || []),
      scored.scoring_version, scored.classification_provisional, status, errorMessage,
    ],
  );
  if (rows[0]) {
    await client.query(
      `INSERT INTO lead_score_history (tenant_id, lead_id, old_score, new_score, old_category, new_category, scoring_evidence, unknown_fields, reason, scoring_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`,
      [
        tenantId, leadId,
        previous.rows[0]?.intent_score ?? null, scored.intent_score,
        previous.rows[0]?.lead_temperature || previous.rows[0]?.intent_category || null, scored.lead_temperature,
        JSON.stringify(scored.scoring_evidence || []), JSON.stringify(scored.unknown_fields || []),
        reason || (status === 'pending_retry' ? 'qualification_retry' : 'qualification'),
        scored.scoring_version,
      ],
    );
  }
  return rows[0];
}

function followupDeliveryChannel(channelHint) {
  const raw = String(channelHint || '').toLowerCase();
  if (raw === 'voice') return 'sms';
  if (raw === 'website') return 'email';
  if (raw === 'whatsapp' || raw === 'sms' || raw === 'email') return raw;
  return 'sms';
}

async function scheduleFollowup(client, tenantId, lead, channelHint) {
  if (!lead?.id) return null;
  if (['converted', 'lost', 'opted_out', 'archived'].includes(lead.lead_status)) return null;
  const channel = followupDeliveryChannel(channelHint);
  const delay = lead.lead_temperature === 'HOT' || lead.intent_category === 'HOT'
    ? '1 hour'
    : lead.lead_temperature === 'MEDIUM' || lead.intent_category === 'MEDIUM'
      ? '1 day'
      : '3 days';
  const { rows } = await client.query(
    `INSERT INTO followup_sequences (tenant_id, lead_id, sequence_status, next_followup_at, current_step, channel)
     SELECT $1,$2,'active', now() + $3::interval, 0, $4
     WHERE NOT EXISTS (
       SELECT 1 FROM followup_sequences
       WHERE tenant_id=$1 AND lead_id=$2 AND sequence_status IN ('active','paused')
     )
     RETURNING *`,
     [tenantId, lead.id, delay, channel],
  );
  return rows[0] || null;
}

function agentMatchesIntent(specialization, intentFocus, intent) {
  const tags = []
    .concat(Array.isArray(intentFocus) ? intentFocus : [])
    .concat(Array.isArray(specialization) ? specialization : [])
    .map((v) => String(v).toLowerCase());
  if (!intent || intent === 'UNKNOWN') return true;
  if (tags.some((t) => String(intent).toLowerCase() === t)) return true;
  const aliases = INTENT_FOCUS[intent] || [];
  return aliases.some((alias) => tags.includes(alias));
}

async function assignEligibleAgent(client, tenantId, leadId, preferredLocation, propertyType, leadIntent) {
  const { rows } = await client.query(
    `SELECT a.id, a.specialization, a.intent_focus, a.service_areas, a.availability_configuration,
            (SELECT count(*) FROM leads l WHERE l.tenant_id=$1 AND l.assigned_agent_id=a.id AND l.lead_status NOT IN ('converted','lost','archived')) AS open_leads
     FROM agents a
     WHERE a.tenant_id=$1 AND a.status='active'
     ORDER BY open_leads ASC, a.updated_at ASC`,
    [tenantId],
  );
  if (!rows.length) return null;

  const now = new Date();
  const hour = now.getUTCHours();
  function available(agent) {
    const cfg = agent.availability_configuration || {};
    if (cfg.available === false) return false;
    if (cfg.quiet_hours_start != null && cfg.quiet_hours_end != null) {
      const start = Number(String(cfg.quiet_hours_start).slice(0, 2));
      const end = Number(String(cfg.quiet_hours_end).slice(0, 2));
      if (Number.isFinite(start) && Number.isFinite(end) && hour >= start && hour < end) return false;
    }
    return true;
  }

  function areaMatch(agent) {
    const areas = agent.service_areas || [];
    if (!preferredLocation || !Array.isArray(areas) || areas.length === 0) return true;
    return areas.some((area) => String(area).toLowerCase().includes(String(preferredLocation).toLowerCase())
      || String(preferredLocation).toLowerCase().includes(String(area).toLowerCase()));
  }

  const ranked = [
    rows.filter((a) => agentMatchesIntent(a.specialization, a.intent_focus, leadIntent) && areaMatch(a) && available(a)),
    rows.filter((a) => agentMatchesIntent(a.specialization, a.intent_focus, leadIntent) && available(a)),
    rows.filter((a) => available(a)),
    rows,
  ];
  const chosen = ranked.find((list) => list.length)?.[0];
  if (!chosen) return null;

  await client.query(
    `UPDATE leads SET assigned_agent_id=$3, updated_at=now()
     WHERE tenant_id=$1 AND id=$2 AND assigned_agent_id IS NULL`,
    [tenantId, leadId, chosen.id],
  );
  await client.query(
    `INSERT INTO agent_assignments (tenant_id, lead_id, agent_id, assignment_type, reason)
     VALUES ($1,$2,$3,'automatic',$4)`,
    [tenantId, leadId, chosen.id, `intent=${leadIntent || 'UNKNOWN'} area=${preferredLocation || 'any'}`],
  );
  return chosen.id;
}

module.exports = {
  extractAndScore,
  persistQualification,
  scheduleFollowup,
  followupDeliveryChannel,
  assignEligibleAgent,
  EXTRACTION_INSTRUCTIONS,
  INTENT_FOCUS,
};
