'use strict';

// Deterministic multi-intent scoring. Gemini extracts facts; this module
// never trusts an LLM-supplied score or temperature.
const SCORING_VERSION = 'v2';
const TOTAL_MAX = 100;

const INTENTS = Object.freeze(['BUY', 'SELL', 'RENT', 'RENT_OUT', 'INVEST', 'UNKNOWN']);

const INTENT_ALIASES = Object.freeze({
  buy: 'BUY',
  buying: 'BUY',
  purchase: 'BUY',
  purchaser: 'BUY',
  sell: 'SELL',
  selling: 'SELL',
  list: 'SELL',
  listing: 'SELL',
  seller: 'SELL',
  rent: 'RENT',
  rental: 'RENT',
  tenant: 'RENT',
  lease: 'RENT',
  rent_out: 'RENT_OUT',
  rentout: 'RENT_OUT',
  landlord: 'RENT_OUT',
  lease_out: 'RENT_OUT',
  invest: 'INVEST',
  investment: 'INVEST',
  investor: 'INVEST',
  unknown: 'UNKNOWN',
  general_inquiry: 'UNKNOWN',
  property_inquiry: 'UNKNOWN',
});

const TIMELINE_POINTS = Object.freeze({
  within_30_days: 20,
  within_2_months: 16,
  within_60_days: 16,
  two_months: 16,
  '2_months': 16,
  '31_to_90_days': 16,
  '3_to_6_months': 12,
  '6_to_12_months': 7,
  over_12_months: 3,
});

const FINANCIAL_POINTS = Object.freeze({
  preapproved: 20,
  proof_of_funds: 20,
  cash_ready: 18,
  planning_financing: 8,
});

const DECISION_POINTS = Object.freeze({
  ready_for_viewing: 10,
  ready_for_consultation: 8,
  actively_comparing: 5,
  researching: 3,
});

const OWNERSHIP_POINTS = Object.freeze({
  ready_to_list: 15,
  owner_occupied: 12,
  vacant: 10,
  tenant_occupied: 7,
  considering: 5,
});

const CONDITION_POINTS = Object.freeze({
  excellent: 10,
  good: 8,
  fair: 5,
  needs_work: 3,
});

const STRATEGY_POINTS = Object.freeze({
  buy_and_hold: 10,
  fix_and_flip: 10,
  brrrr: 9,
  short_term_rental: 8,
  development: 8,
  '1031_exchange': 9,
});

function isNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function cleanText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function normalizeIntent(raw) {
  if (!raw) return 'UNKNOWN';
  const upper = String(raw).trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (INTENTS.includes(upper)) return upper;
  const alias = INTENT_ALIASES[String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_')];
  return alias || 'UNKNOWN';
}

function addFactor(factors, name, max, points, evidence) {
  factors.push({ name, max, points, evidence: evidence || [] });
}

function hasValue(value) {
  if (value === null || value === undefined || value === '' || value === 'unknown') return false;
  if (typeof value === 'number') return Number.isFinite(value);
  return true;
}

function requiredFieldsFor(intent) {
  switch (intent) {
    case 'BUY':
      return ['budget', 'preferred_location', 'property_type', 'bedrooms', 'financial_readiness', 'timeline'];
    case 'SELL':
      return ['preferred_location', 'property_type', 'bedrooms', 'estimated_value', 'expected_selling_price', 'property_condition', 'timeline', 'ownership_readiness'];
    case 'RENT':
      return ['preferred_location', 'budget', 'property_type', 'bedrooms', 'move_in_date', 'lease_duration'];
    case 'RENT_OUT':
      return ['preferred_location', 'property_type', 'bedrooms', 'expected_rent', 'availability_date', 'property_condition'];
    case 'INVEST':
      return ['budget', 'preferred_location', 'investment_strategy', 'investment_horizon', 'investment_objectives'];
    default:
      return ['lead_intent'];
  }
}

function fieldPresent(extracted, field) {
  if (field === 'budget') return isNumber(extracted.budget_min) || isNumber(extracted.budget_max);
  if (field === 'timeline') return Boolean(cleanText(extracted.timeline) && TIMELINE_POINTS[extracted.timeline]);
  return hasValue(extracted[field]);
}

function scoreBuy(extracted, factors, unknownFields) {
  const intent = cleanText(extracted.buying_intent) || 'buy';
  addFactor(factors, 'intent', 20, 20, [`lead_intent=BUY`, `buying_intent=${intent}`]);

  const timeline = cleanText(extracted.timeline);
  if (timeline && Object.prototype.hasOwnProperty.call(TIMELINE_POINTS, timeline)) {
    addFactor(factors, 'timeline', 20, TIMELINE_POINTS[timeline], [`timeline=${timeline}`]);
  } else unknownFields.add('timeline');

  const minBudget = isNumber(extracted.budget_min) ? extracted.budget_min : null;
  const maxBudget = isNumber(extracted.budget_max) ? extracted.budget_max : null;
  if (minBudget !== null || maxBudget !== null) {
    const validRange = minBudget === null || maxBudget === null || maxBudget >= minBudget;
    addFactor(factors, 'budget', 15, validRange ? (minBudget !== null && maxBudget !== null ? 15 : 10) : 0, [`budget=${minBudget ?? '?'}-${maxBudget ?? '?'}`]);
  } else unknownFields.add('budget');

  scoreRequirements(extracted, factors, unknownFields, 15);

  const financial = cleanText(extracted.financial_readiness);
  if (financial && Object.prototype.hasOwnProperty.call(FINANCIAL_POINTS, financial)) {
    addFactor(factors, 'financial_readiness', 20, FINANCIAL_POINTS[financial], [`financial_readiness=${financial}`]);
  } else unknownFields.add('financial_readiness');

  const decision = cleanText(extracted.decision_readiness);
  if (decision && Object.prototype.hasOwnProperty.call(DECISION_POINTS, decision)) {
    addFactor(factors, 'decision_readiness', 10, DECISION_POINTS[decision], [`decision_readiness=${decision}`]);
  } else unknownFields.add('decision_readiness');

  if (extracted.has_home_to_sell) {
    addFactor(factors, 'dual_transaction', 10, 10, ['contingency=buyer_has_home_to_sell']);
  }
}

function scoreSell(extracted, factors, unknownFields) {
  addFactor(factors, 'intent', 20, 20, ['lead_intent=SELL']);
  scoreLocationTypeBeds(extracted, factors, unknownFields, { location: 10, type: 8, beds: 7 });

  if (isNumber(extracted.estimated_value) || isNumber(extracted.expected_selling_price)) {
    const points = isNumber(extracted.estimated_value) && isNumber(extracted.expected_selling_price) ? 20 : 12;
    addFactor(factors, 'value', 20, points, [`estimated_value=${extracted.estimated_value ?? '?'}`, `expected_selling_price=${extracted.expected_selling_price ?? '?'}`]);
  } else {
    unknownFields.add('estimated_value');
    unknownFields.add('expected_selling_price');
  }

  const condition = cleanText(extracted.property_condition);
  if (condition && Object.prototype.hasOwnProperty.call(CONDITION_POINTS, condition)) {
    addFactor(factors, 'property_condition', 10, CONDITION_POINTS[condition], [`property_condition=${condition}`]);
  } else unknownFields.add('property_condition');

  const timeline = cleanText(extracted.timeline);
  if (timeline && Object.prototype.hasOwnProperty.call(TIMELINE_POINTS, timeline)) {
    addFactor(factors, 'timeline', 15, Math.min(15, TIMELINE_POINTS[timeline]), [`timeline=${timeline}`]);
  } else unknownFields.add('timeline');

  const ownership = cleanText(extracted.ownership_readiness);
  if (ownership && Object.prototype.hasOwnProperty.call(OWNERSHIP_POINTS, ownership)) {
    addFactor(factors, 'ownership_readiness', 10, Math.min(10, OWNERSHIP_POINTS[ownership]), [`ownership_readiness=${ownership}`]);
  } else unknownFields.add('ownership_readiness');
}

function scoreRent(extracted, factors, unknownFields) {
  addFactor(factors, 'intent', 20, 20, ['lead_intent=RENT']);
  if (cleanText(extracted.preferred_location)) {
    addFactor(factors, 'location', 15, 15, [`preferred_location=${extracted.preferred_location}`]);
  } else unknownFields.add('preferred_location');

  const minBudget = isNumber(extracted.budget_min) ? extracted.budget_min : null;
  const maxBudget = isNumber(extracted.budget_max) ? extracted.budget_max : null;
  if (minBudget !== null || maxBudget !== null) {
    addFactor(factors, 'budget', 20, minBudget !== null && maxBudget !== null ? 20 : 12, [`rental_budget=${minBudget ?? '?'}-${maxBudget ?? '?'}`]);
  } else unknownFields.add('budget');

  if (cleanText(extracted.property_type)) {
    addFactor(factors, 'property_type', 10, 10, [`property_type=${extracted.property_type}`]);
  } else unknownFields.add('property_type');

  if (isNumber(extracted.bedrooms) || extracted.bedrooms) {
    addFactor(factors, 'bedrooms', 10, 10, [`bedrooms=${extracted.bedrooms}`]);
  } else unknownFields.add('bedrooms');

  if (hasValue(extracted.move_in_date)) {
    addFactor(factors, 'move_in_date', 15, 15, [`move_in_date=${extracted.move_in_date}`]);
  } else unknownFields.add('move_in_date');

  if (cleanText(extracted.lease_duration)) {
    addFactor(factors, 'lease_duration', 10, 10, [`lease_duration=${extracted.lease_duration}`]);
  } else unknownFields.add('lease_duration');
}

function scoreRentOut(extracted, factors, unknownFields) {
  addFactor(factors, 'intent', 20, 20, ['lead_intent=RENT_OUT']);
  scoreLocationTypeBeds(extracted, factors, unknownFields, { location: 15, type: 10, beds: 10 });
  if (isNumber(extracted.expected_rent)) {
    addFactor(factors, 'expected_rent', 20, 20, [`expected_rent=${extracted.expected_rent}`]);
  } else unknownFields.add('expected_rent');
  if (hasValue(extracted.availability_date)) {
    addFactor(factors, 'availability_date', 15, 15, [`availability_date=${extracted.availability_date}`]);
  } else unknownFields.add('availability_date');
  const condition = cleanText(extracted.property_condition);
  if (condition && Object.prototype.hasOwnProperty.call(CONDITION_POINTS, condition)) {
    addFactor(factors, 'property_condition', 10, CONDITION_POINTS[condition], [`property_condition=${condition}`]);
  } else unknownFields.add('property_condition');
}

function scoreInvest(extracted, factors, unknownFields) {
  addFactor(factors, 'intent', 20, 20, ['lead_intent=INVEST']);
  const minBudget = isNumber(extracted.budget_min) ? extracted.budget_min : null;
  const maxBudget = isNumber(extracted.budget_max) ? extracted.budget_max : null;
  if (minBudget !== null || maxBudget !== null) {
    addFactor(factors, 'budget', 25, minBudget !== null && maxBudget !== null ? 25 : 16, [`investment_budget=${minBudget ?? '?'}-${maxBudget ?? '?'}`]);
  } else unknownFields.add('budget');
  if (cleanText(extracted.preferred_location)) {
    addFactor(factors, 'preferred_market', 15, 15, [`preferred_location=${extracted.preferred_location}`]);
  } else unknownFields.add('preferred_location');
  const strategy = cleanText(extracted.investment_strategy);
  if (strategy && Object.prototype.hasOwnProperty.call(STRATEGY_POINTS, strategy)) {
    addFactor(factors, 'investment_strategy', 15, STRATEGY_POINTS[strategy] > 15 ? 15 : STRATEGY_POINTS[strategy] + 5, [`investment_strategy=${strategy}`]);
  } else if (strategy) {
    addFactor(factors, 'investment_strategy', 15, 10, [`investment_strategy=${strategy}`]);
  } else unknownFields.add('investment_strategy');
  if (cleanText(extracted.investment_horizon) || (cleanText(extracted.timeline) && TIMELINE_POINTS[extracted.timeline])) {
    const horizon = extracted.investment_horizon || extracted.timeline;
    addFactor(factors, 'investment_horizon', 15, 15, [`investment_horizon=${horizon}`]);
  } else unknownFields.add('investment_horizon');
  if (cleanText(extracted.investment_objectives)) {
    addFactor(factors, 'investment_objectives', 10, 10, ['investment_objectives=provided']);
  } else unknownFields.add('investment_objectives');
}

function scoreUnknown(extracted, factors, unknownFields) {
  unknownFields.add('lead_intent');
  if (cleanText(extracted.preferred_location)) {
    addFactor(factors, 'location', 10, 6, [`preferred_location=${extracted.preferred_location}`]);
  }
  if (cleanText(extracted.property_type)) {
    addFactor(factors, 'property_type', 8, 4, [`property_type=${extracted.property_type}`]);
  }
}

function scoreRequirements(extracted, factors, unknownFields, max) {
  const requirementPoints = [
    ['preferred_location', 5],
    ['property_type', 4],
    ['bedrooms', 3],
    ['bathrooms', 3],
  ];
  const requirementEvidence = [];
  let requirementsScore = 0;
  for (const [field, points] of requirementPoints) {
    const value = field === 'bedrooms' || field === 'bathrooms' ? extracted[field] : cleanText(extracted[field]);
    if ((typeof value === 'number' && Number.isFinite(value) && value >= 0) || value) {
      requirementsScore += points;
      requirementEvidence.push(`${field}=provided`);
    }
  }
  if (requirementsScore > 0) {
    addFactor(factors, 'requirements', max, Math.min(max, requirementsScore), requirementEvidence);
  } else unknownFields.add('requirements');
}

function scoreLocationTypeBeds(extracted, factors, unknownFields, weights) {
  if (cleanText(extracted.preferred_location)) {
    addFactor(factors, 'location', weights.location, weights.location, [`preferred_location=${extracted.preferred_location}`]);
  } else unknownFields.add('preferred_location');
  if (cleanText(extracted.property_type)) {
    addFactor(factors, 'property_type', weights.type, weights.type, [`property_type=${extracted.property_type}`]);
  } else unknownFields.add('property_type');
  if (isNumber(extracted.bedrooms) || extracted.bedrooms) {
    addFactor(factors, 'bedrooms', weights.beds, weights.beds, [`bedrooms=${extracted.bedrooms}`]);
  } else unknownFields.add('bedrooms');
}

function qualificationProgress(intent, extracted) {
  const required = requiredFieldsFor(intent);
  if (!required.length) return 0;
  const filled = required.filter((field) => fieldPresent(extracted, field)).length;
  return Math.round((filled / required.length) * 100);
}

function calculateLeadScore(extracted = {}) {
  const factors = [];
  const unknownFields = new Set(Array.isArray(extracted.unknown_fields) ? extracted.unknown_fields : []);
  const evidence = Array.isArray(extracted.evidence) ? extracted.evidence.filter((v) => typeof v === 'string') : [];
  const leadIntent = normalizeIntent(extracted.lead_intent || extracted.buying_intent);

  switch (leadIntent) {
    case 'BUY':
      scoreBuy(extracted, factors, unknownFields);
      break;
    case 'SELL':
      scoreSell(extracted, factors, unknownFields);
      break;
    case 'RENT':
      scoreRent(extracted, factors, unknownFields);
      break;
    case 'RENT_OUT':
      scoreRentOut(extracted, factors, unknownFields);
      break;
    case 'INVEST':
      scoreInvest(extracted, factors, unknownFields);
      break;
    default:
      scoreUnknown(extracted, factors, unknownFields);
  }

  const rawScore = factors.reduce((sum, factor) => sum + factor.points, 0);
  const observedMax = factors.reduce((sum, factor) => sum + factor.max, 0);
  const coverage = observedMax / TOTAL_MAX;
  const normalizedScore = observedMax === 0 ? 0 : (rawScore / observedMax) * TOTAL_MAX;
  const score = Math.max(0, Math.min(100, Math.round(normalizedScore * (0.5 + (0.5 * coverage)))));
  const confidence = typeof extracted.confidence === 'number'
    ? Math.max(0, Math.min(1, extracted.confidence))
    : 0;
  const required = requiredFieldsFor(leadIntent);
  const missingRequired = required.filter((field) => !fieldPresent(extracted, field));
  const insufficientEvidence = leadIntent === 'UNKNOWN'
    || observedMax === 0
    || coverage < 0.35
    || Boolean(extracted.qualification_failed)
    || missingRequired.length > Math.ceil(required.length * 0.6);
  const provisional = insufficientEvidence || coverage < 0.7 || confidence < 0.7 || Boolean(extracted.needs_human_review) || unknownFields.size > 0;
  const wantsAppointment = Boolean(
    extracted.wants_appointment
    || extracted.appointment_requested
    || extracted.has_scheduled_appointment
    || extracted.decision_readiness === 'ready_for_viewing'
    || extracted.decision_readiness === 'ready_for_consultation'
    || (extracted.ownership_readiness === 'ready_to_list' && extracted.timeline === 'within_30_days')
  );

  const isHighValueClient = Boolean(
    (extracted.budget_max && extracted.budget_max >= 800000)
    || (extracted.estimated_value && extracted.estimated_value >= 800000)
    || (extracted.financial_readiness === 'cash_ready' && ((extracted.budget_max && extracted.budget_max >= 500000) || (extracted.estimated_value && extracted.estimated_value >= 500000)))
  );

  const temperature = insufficientEvidence
    ? 'PENDING'
    : wantsAppointment
      ? 'HOT'
      : (score >= 75 && isHighValueClient)
        ? 'HOT'
        : score >= 40 ? 'MEDIUM' : 'COLD';
  const progress = qualificationProgress(leadIntent, extracted);

  return {
    scoring_version: SCORING_VERSION,
    raw_score: rawScore,
    intent_score: score,
    lead_score: score,
    lead_intent: leadIntent,
    lead_temperature: temperature,
    intent_category: temperature,
    intent_confidence: confidence,
    coverage: Number(coverage.toFixed(4)),
    classification_provisional: provisional,
    scoring_evidence: [...evidence, ...factors.flatMap((factor) => factor.evidence)],
    unknown_fields: [...unknownFields].sort(),
    missing_required_fields: missingRequired,
    qualification_progress: progress,
    factor_breakdown: factors.map(({ name, max, points }) => ({ name, max, points })),
    clarification_required: provisional,
  };
}

module.exports = {
  SCORING_VERSION,
  INTENTS,
  calculateLeadScore,
  normalizeIntent,
  requiredFieldsFor,
  qualificationProgress,
};
