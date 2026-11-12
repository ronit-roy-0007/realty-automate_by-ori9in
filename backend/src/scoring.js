'use strict';

const { calculateLeadScore, normalizeIntent, requiredFieldsFor, qualificationProgress } = require('../../scripts/lead_scoring');

function mergeFacts(existing = {}, extracted = {}) {
  const merged = { ...existing };
  for (const [key, value] of Object.entries(extracted || {})) {
    if (value === null || value === undefined || value === '' || value === 'unknown') continue;
    if (key === 'conversation_error') continue;
    if (['lead_temperature', 'intent_category', 'intent_score', 'lead_score', 'score', 'raw_score'].includes(key)) continue;
    if (key === 'lead_intent' && String(value).toUpperCase() === 'UNKNOWN' && existing.lead_intent && String(existing.lead_intent).toUpperCase() !== 'UNKNOWN') {
      continue;
    }
    merged[key] = value;
  }
  if (merged.lead_intent || merged.buying_intent) {
    merged.lead_intent = normalizeIntent(merged.lead_intent || merged.buying_intent);
  }
  if (existing.lead_intent && existing.lead_intent !== 'UNKNOWN' && (!merged.lead_intent || merged.lead_intent === 'UNKNOWN')) {
    merged.lead_intent = existing.lead_intent;
  }
  return merged;
}

function scoreLead(extracted, options = {}) {
  const payload = { ...extracted };
  if (options.qualificationFailed) payload.qualification_failed = true;
  if (!payload.lead_intent && payload.buying_intent) {
    payload.lead_intent = normalizeIntent(payload.buying_intent);
  }
  const result = calculateLeadScore(payload);
  if (options.qualificationFailed) {
    result.lead_temperature = 'PENDING';
    result.intent_category = 'PENDING';
    result.classification_provisional = true;
    result.clarification_required = true;
  }
  return result;
}

module.exports = { calculateLeadScore, mergeFacts, scoreLead, normalizeIntent, requiredFieldsFor, qualificationProgress };
