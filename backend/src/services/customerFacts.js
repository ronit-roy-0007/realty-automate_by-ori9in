'use strict';

const { normalizeIntent, requiredFieldsFor, qualificationProgress } = require('../scoring');

const BUYING_INTENTS = new Set([
  'buy', 'sell', 'rent', 'rent_out', 'invest', 'landlord', 'investor', 'property_inquiry', 'general_inquiry',
]);

const TIMELINES = new Set([
  'within_30_days',
  'within_2_months',
  'within_60_days',
  'two_months',
  '2_months',
  '31_to_90_days',
  '3_to_6_months',
  '6_to_12_months',
  'over_12_months',
  'undecided',
]);

const PROPERTY_TYPE_ALIASES = Object.freeze({
  house: 'single_family',
  home: 'single_family',
  'single family': 'single_family',
  single_family: 'single_family',
  condo: 'condo',
  condominium: 'condo',
  townhome: 'townhome',
  townhouse: 'townhome',
  apartment: 'apartment',
  apt: 'apartment',
  duplex: 'multi_family',
  multi_family: 'multi_family',
  multifamily: 'multi_family',
  land: 'land',
  lot: 'land',
  commercial: 'commercial',
  other: 'other',
});

const BLOCKED_KEYS = new Set([
  'lead_temperature',
  'intent_category',
  'intent_score',
  'lead_score',
  'raw_score',
  'score',
  'classification_provisional',
  'qualification_status',
  'scoring_evidence',
  'scoring_version',
  'conversation_error',
]);

function isEmpty(value) {
  return value === null || value === undefined || value === '' || value === 'unknown' || value === 'null' || value === 'undefined';
}

function sanitizeText(value, max = 120) {
  if (isEmpty(value)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim().replace(/\s+/g, ' ');
  if (!text || text.length > max) return null;
  return text;
}

function sanitizeNumber(value, { min = 0, max = 1e12, step = null } = {}) {
  if (isEmpty(value)) return null;
  let numeric = value;
  if (typeof numeric === 'string') {
    const cleaned = numeric.replace(/[$,\s]/g, '');
    if (!cleaned || /[^0-9.]/.test(cleaned)) return null;
    numeric = Number(cleaned);
  }
  if (typeof numeric !== 'number' || !Number.isFinite(numeric) || numeric < min || numeric > max) return null;
  if (step === 1) return Math.round(numeric);
  if (step === 0.5) return Math.round(numeric * 2) / 2;
  return numeric;
}

function sanitizeBuyingIntent(value) {
  if (isEmpty(value)) return null;
  const raw = String(value).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (BUYING_INTENTS.has(raw)) return raw;
  const fromLead = normalizeIntent(raw);
  if (fromLead === 'BUY') return 'buy';
  if (fromLead === 'SELL') return 'sell';
  if (fromLead === 'RENT') return 'rent';
  if (fromLead === 'RENT_OUT') return 'rent_out';
  if (fromLead === 'INVEST') return 'invest';
  return null;
}

function sanitizeTimeline(value) {
  if (isEmpty(value)) return null;
  const raw = String(value).trim().toLowerCase().replace(/[\s-]+/g, '_');
  const aliases = {
    asap: 'within_30_days',
    immediately: 'within_30_days',
    this_month: 'within_30_days',
    within_30: 'within_30_days',
    '30_days': 'within_30_days',
    two_months: 'within_2_months',
    '2_months': 'within_2_months',
    within_two_months: 'within_2_months',
    within_2_months: 'within_2_months',
    within_60_days: 'within_2_months',
    '60_days': 'within_2_months',
    '90_days': '31_to_90_days',
    three_to_six_months: '3_to_6_months',
    six_months: '3_to_6_months',
    undecided: 'undecided',
    later: 'over_12_months',
  };
  const mapped = aliases[raw] || raw;
  return TIMELINES.has(mapped) ? mapped : null;
}

function sanitizePropertyType(value) {
  const text = sanitizeText(value, 80);
  if (!text) return null;
  const key = text.toLowerCase().replace(/[_-]+/g, ' ').trim();
  if (PROPERTY_TYPE_ALIASES[key]) return PROPERTY_TYPE_ALIASES[key];
  if (PROPERTY_TYPE_ALIASES[key.replace(/\s+/g, '_')]) return PROPERTY_TYPE_ALIASES[key.replace(/\s+/g, '_')];
  if (/^[a-z0-9][a-z0-9_\s-]{0,78}$/i.test(text)) return key.replace(/\s+/g, '_');
  return null;
}

function sanitizeDate(value) {
  const text = sanitizeText(value, 10);
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const date = new Date(`${text}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text ? null : text;
}

function sanitizeRequirements(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value).slice(0, 30);
  const safe = {};
  for (const [rawKey, rawValue] of entries) {
    const key = sanitizeText(rawKey, 60);
    if (!key || /password|secret|token|ssn|social_security/i.test(key)) continue;
    if (typeof rawValue === 'string' || typeof rawValue === 'number' || typeof rawValue === 'boolean') {
      const valueText = typeof rawValue === 'string' ? sanitizeText(rawValue, 300) : rawValue;
      if (valueText !== null && valueText !== undefined) safe[key] = valueText;
    }
  }
  return Object.keys(safe).length ? safe : null;
}

function sanitizeCustomerFacts(extracted = {}, existing = {}) {
  const incoming = extracted && typeof extracted === 'object' && !Array.isArray(extracted) ? extracted : {};
  const buyingIntent = sanitizeBuyingIntent(incoming.buying_intent || incoming.lead_intent);
  const leadIntentRaw = incoming.lead_intent || incoming.buying_intent;
  let leadIntent = leadIntentRaw ? normalizeIntent(leadIntentRaw) : null;
  if (leadIntent === 'UNKNOWN') leadIntent = null;

  const budgetMin = sanitizeNumber(incoming.budget_min, { min: 0, max: 1e12 });
  const budgetMax = sanitizeNumber(incoming.budget_max, { min: 0, max: 1e12 });
  let nextMin = budgetMin;
  let nextMax = budgetMax;
  if (nextMin != null && nextMax != null && nextMax < nextMin) {
    nextMin = null;
    nextMax = null;
  }
  const existingMin = existing.budget_min == null ? null : Number(existing.budget_min);
  const existingMax = existing.budget_max == null ? null : Number(existing.budget_max);
  const projectedMin = nextMin != null ? nextMin : existingMin;
  const projectedMax = nextMax != null ? nextMax : existingMax;
  if (projectedMin != null && projectedMax != null && projectedMax < projectedMin) {
    nextMin = null;
    nextMax = null;
  }

  const facts = {
    buying_intent: buyingIntent,
    lead_intent: leadIntent,
    budget_min: nextMin,
    budget_max: nextMax,
    preferred_location: sanitizeText(incoming.preferred_location, 120),
    property_type: sanitizePropertyType(incoming.property_type),
    bedrooms: sanitizeNumber(incoming.bedrooms, { min: 0, max: 20, step: 0.5 }),
    bathrooms: sanitizeNumber(incoming.bathrooms, { min: 0, max: 20, step: 0.5 }),
    purchase_timeline: sanitizeTimeline(incoming.purchase_timeline || incoming.timeline),
    timeline: sanitizeTimeline(incoming.timeline || incoming.purchase_timeline),
    financial_readiness: sanitizeText(incoming.financial_readiness, 60),
    decision_readiness: sanitizeText(incoming.decision_readiness, 60),
    estimated_value: sanitizeNumber(incoming.estimated_value, { min: 0, max: 1e12 }),
    expected_selling_price: sanitizeNumber(incoming.expected_selling_price, { min: 0, max: 1e12 }),
    property_condition: sanitizeText(incoming.property_condition, 60),
    ownership_readiness: sanitizeText(incoming.ownership_readiness, 60),
    expected_rent: sanitizeNumber(incoming.expected_rent, { min: 0, max: 1e12 }),
    availability_date: sanitizeDate(incoming.availability_date),
    lease_duration: sanitizeText(incoming.lease_duration, 60),
    move_in_date: sanitizeDate(incoming.move_in_date),
    investment_strategy: sanitizeText(incoming.investment_strategy, 80),
    investment_horizon: sanitizeText(incoming.investment_horizon, 80),
    investment_objectives: sanitizeText(incoming.investment_objectives, 160),
    requirements: sanitizeRequirements(incoming.requirements || incoming.additional_requirements),
    has_home_to_sell: (incoming.has_home_to_sell === true || incoming.has_home_to_sell === 'true' || Boolean(incoming.has_home_to_sell)) ? true : undefined,
    appointment_requested: (incoming.appointment_requested === true || incoming.appointment_requested === 'true' || existing.appointment_requested === true) ? true : undefined,
    wants_appointment: (incoming.wants_appointment === true || incoming.wants_appointment === 'true' || existing.wants_appointment === true) ? true : undefined,
    appointment_time: sanitizeText(incoming.appointment_time || existing.appointment_time, 120),
    full_name: sanitizeText(incoming.full_name || incoming.name || existing.full_name, 120),
    phone: sanitizeText(incoming.phone || existing.phone, 40),
  };

  for (const key of Object.keys(facts)) {
    if (facts[key] == null) delete facts[key];
  }
  for (const key of Object.keys(incoming)) {
    if (BLOCKED_KEYS.has(key)) continue;
  }
  return facts;
}

function mergeCustomerFacts(existing = {}, extracted = {}) {
  const sanitized = sanitizeCustomerFacts(extracted, existing);
  const merged = { ...existing };
  for (const [key, value] of Object.entries(sanitized)) {
    if (value === null || value === undefined || value === '') continue;
    merged[key] = key === 'requirements'
      ? { ...(merged.requirements && typeof merged.requirements === 'object' ? merged.requirements : {}), ...value }
      : value;
  }
  if (merged.timeline && !merged.purchase_timeline) merged.purchase_timeline = merged.timeline;
  if (merged.purchase_timeline && !merged.timeline) merged.timeline = merged.purchase_timeline;
  if (merged.lead_intent || merged.buying_intent) {
    const intent = normalizeIntent(merged.lead_intent || merged.buying_intent);
    if (intent !== 'UNKNOWN') merged.lead_intent = intent;
  }
  if (existing.lead_intent && existing.lead_intent !== 'UNKNOWN' && (!merged.lead_intent || merged.lead_intent === 'UNKNOWN')) {
    merged.lead_intent = existing.lead_intent;
  }
  if (existing.buying_intent && !merged.buying_intent) {
    merged.buying_intent = existing.buying_intent;
  }
  return merged;
}

function coreFactCount(facts = {}) {
  let count = 0;
  if (facts.budget_min != null || facts.budget_max != null) count += 1;
  if (facts.preferred_location) count += 1;
  if (facts.property_type) count += 1;
  if (facts.bedrooms != null) count += 1;
  if (facts.bathrooms != null) count += 1;
  if (facts.purchase_timeline || facts.timeline) count += 1;
  return count;
}

function shouldHandoffQualification(facts = {}, lead = {}, options = {}) {
  if (options.escalate || options.humanTakeover || lead?.human_takeover) return false;
  const status = String(lead?.qualification_status || '').toLowerCase();
  const hasAppointment = Boolean(facts.appointment_requested || facts.wants_appointment);
  if (status === 'completed' && !hasAppointment) return false;
  const intent = normalizeIntent(facts.lead_intent || facts.buying_intent || lead?.lead_intent);
  if (!intent || intent === 'UNKNOWN') return false;
  if (coreFactCount(facts) >= 3) return true;
  const progress = qualificationProgress(intent, {
    ...facts,
    timeline: facts.timeline || facts.purchase_timeline,
  });
  return progress >= 50;
}

async function persistCustomerFacts(client, tenantId, leadId, extracted, existing = {}) {
  if (!client || !tenantId || !leadId) return null;
  let current = existing;
  if (!current || !current.id) {
    const found = await client.query(
      `SELECT id, tenant_id, buying_intent, lead_intent, budget_min, budget_max, preferred_location,
              property_type, bedrooms, bathrooms, purchase_timeline, qualification_status, lead_temperature, intent_score
       FROM leads WHERE tenant_id=$1 AND id=$2 LIMIT 1`,
      [tenantId, leadId],
    );
    current = found.rows[0] || {};
  }
  if (!current.id) return null;
  const facts = sanitizeCustomerFacts(extracted, current);
  if (!Object.keys(facts).length) return current;
  const { rows } = await client.query(
    `UPDATE leads SET
       buying_intent = COALESCE($3, buying_intent),
       lead_intent = CASE WHEN $4::text IN ('BUY', 'SELL', 'RENT', 'RENT_OUT', 'INVEST') THEN $4 ELSE lead_intent END,
       budget_min = COALESCE($5::numeric, budget_min),
       budget_max = COALESCE($6::numeric, budget_max),
       preferred_location = COALESCE($7, preferred_location),
       property_type = COALESCE($8, property_type),
       bedrooms = COALESCE($9::numeric, bedrooms),
       bathrooms = COALESCE($10::numeric, bathrooms),
       purchase_timeline = COALESCE($11, purchase_timeline),
       financial_readiness = COALESCE($12, financial_readiness),
       decision_readiness = COALESCE($13, decision_readiness),
       estimated_value = COALESCE($14::numeric, estimated_value),
       expected_selling_price = COALESCE($15::numeric, expected_selling_price),
       property_condition = COALESCE($16, property_condition),
       ownership_readiness = COALESCE($17, ownership_readiness),
       expected_rent = COALESCE($18::numeric, expected_rent),
       availability_date = COALESCE($19::date, availability_date),
       lease_duration = COALESCE($20, lease_duration),
       move_in_date = COALESCE($21::date, move_in_date),
       investment_strategy = COALESCE($22, investment_strategy),
       investment_horizon = COALESCE($23, investment_horizon),
       investment_objectives = COALESCE($24, investment_objectives),
       requirements = COALESCE(requirements, '{}'::jsonb) || $25::jsonb,
       updated_at = now()
     WHERE tenant_id=$1 AND id=$2
     RETURNING *`,
    [
      tenantId, leadId, facts.buying_intent || null, facts.lead_intent || null,
      facts.budget_min ?? null, facts.budget_max ?? null, facts.preferred_location || null,
      facts.property_type || null, facts.bedrooms ?? null, facts.bathrooms ?? null,
      facts.purchase_timeline || facts.timeline || null, facts.financial_readiness || null,
      facts.decision_readiness || null, facts.estimated_value ?? null,
      facts.expected_selling_price ?? null, facts.property_condition || null,
      facts.ownership_readiness || null, facts.expected_rent ?? null,
      facts.availability_date || null, facts.lease_duration || null, facts.move_in_date || null,
      facts.investment_strategy || null, facts.investment_horizon || null,
      facts.investment_objectives || null, JSON.stringify(facts.requirements || {}),
    ],
  );
  return rows[0] || current;
}

function extractDeterministicFacts(text, existingFacts = {}) {
  const s = String(text || '').trim();
  if (!s) return {};
  const extracted = {};

  // Intent extraction:
  // Note: Check for explicit intent phrases.
  // Rule: "Looking to buy" / "Want to purchase" -> BUY.
  // Rule: "Looking to rent" -> RENT.
  // Rule: "Want to sell my property" -> SELL.
  // Rule: Do not classify BUY as RENT because the customer mentions moving or apartment.
  const hasBuy = /\b(?:looking to buy|want to buy|interested in buying|like to buy|ready to buy|prefer to buy|decided to buy|buy instead|buy a|buy an|purchasing|want to purchase|looking to purchase|first[- ]time (?:home[- ])?buyer)\b/i.test(s)
    || (/\b(?:buy|purchase)\b/i.test(s) && /\b(?:instead|changed my mind|actually|rather than|prefer)\b/i.test(s));
  const hasRent = /\b(?:looking to rent|want to rent|interested in renting|like to rent|prefer to rent|decided to rent|rent instead|ready to rent|for rent|rental property|rent a|rent an|lease an apartment|renter)\b/i.test(s)
    || (/\b(?:rent|rental|lease)\b/i.test(s) && /\b(?:instead|changed my mind|actually|rather than|prefer)\b/i.test(s));
  const hasSell = /\b(?:want to sell|looking to sell|sell my|sell our|prefer to sell|decided to sell|sell instead|listing my|list my (?:property|house|home)|selling my (?:house|home|property)|seller)\b/i.test(s)
    || (/\bsell\b/i.test(s) && /\b(?:instead|changed my mind|actually|rather than|prefer)\b/i.test(s));
  const hasContingentSale = /\b(?:sell (?:my|our|current) (?:house|home|condo|property)|contingent on selling|need to sell first|have a (?:home|house) to sell)\b/i.test(s);
  if (hasContingentSale) {
    extracted.has_home_to_sell = true;
  }
  const hasRentOut = /\b(?:rent out|lease out|landlord|list (?:my |a )?rental|manage my rental)\b/i.test(s);
  const hasInvest = /\b(?:invest in|investment property|investor|cash flow|1031 exchange|fix and flip|buy and hold)\b/i.test(s);
  const hasInquiry = /\b(?:general inquiry|just asking|have a question)\b/i.test(s);

  if (hasRentOut) {
    extracted.lead_intent = 'RENT_OUT';
    extracted.buying_intent = 'rent_out';
  } else if (hasBuy && !hasRent && !hasSell) {
    extracted.lead_intent = 'BUY';
    extracted.buying_intent = 'buy';
  } else if (hasRent && !hasBuy && !hasSell) {
    extracted.lead_intent = 'RENT';
    extracted.buying_intent = 'rent';
  } else if (hasSell && !hasBuy && !hasRent) {
    extracted.lead_intent = 'SELL';
    extracted.buying_intent = 'sell';
  } else if (hasInvest) {
    extracted.lead_intent = 'INVEST';
    extracted.buying_intent = 'invest';
  } else if (hasInquiry) {
    extracted.lead_intent = 'UNKNOWN';
    extracted.buying_intent = 'general_inquiry';
  } else if (hasBuy && hasRent) {
    // If both words appear (e.g. "I previously wanted to buy, but now looking to rent" vs "looking to buy a 2-bedroom rental apartment")
    if (/\b(?:now|decided to|prefer to|instead|changed my mind|rather)\s+(?:rent|looking to rent)\b/i.test(s)) {
      extracted.lead_intent = 'RENT';
      extracted.buying_intent = 'rent';
    } else {
      extracted.lead_intent = 'BUY';
      extracted.buying_intent = 'buy';
    }
  }
  if (extracted.buying_intent) {
    extracted.intent = extracted.buying_intent;
  }

  // Location:
  const cityStateMatch = s.match(/\b([A-Z][a-zA-Z\s]+),\s*([A-Z]{2})\b/);
  if (cityStateMatch) {
    extracted.preferred_location = `${cityStateMatch[1].trim()}, ${cityStateMatch[2].trim()}`;
    extracted.location = extracted.preferred_location;
  } else {
    const knownCityMatch = s.match(/\b(Dallas|Plano|Irving|Austin|Houston|Miami|Chicago|Fort Worth|Arlington)\b/i);
    if (knownCityMatch) {
      const cityName = knownCityMatch[1].trim();
      extracted.preferred_location = cityName;
      extracted.location = `${cityName}, TX`;
    }
  }

  // Bedrooms:
  const wordToNum = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
  const bedMatch = s.match(/\b(\d+|one|two|three|four|five|six)\s*(?:-|\s)?(?:bed|bedroom|br|bd)s?\b/i);
  if (bedMatch) {
    const val = bedMatch[1].toLowerCase();
    extracted.bedrooms = wordToNum[val] || Number(val);
  }

  // Bathrooms:
  const bathMatch = s.match(/\b(\d+(?:\.\d+)?|one|two|three|four|five)\s*(?:-|\s)?(?:bath|bathroom|ba)s?\b/i);
  if (bathMatch) {
    const val = bathMatch[1].toLowerCase();
    extracted.bathrooms = wordToNum[val] || Number(val);
  }

  // Property type:
  if (/\b(?:apartment|apt)s?\b/i.test(s)) {
    extracted.property_type = 'apartment';
  } else if (/\b(?:condo|condominium)s?\b/i.test(s)) {
    extracted.property_type = 'condo';
  } else if (/\b(?:townhome|townhouse)s?\b/i.test(s)) {
    extracted.property_type = 'townhome';
  } else if (/\b(?:single[_\s-]?family|house|home)s?\b/i.test(s)) {
    extracted.property_type = 'single_family';
  } else if (/\b(?:duplex|multi[_\s-]?family|multifamily)s?\b/i.test(s)) {
    extracted.property_type = 'multi_family';
  }

  // Timeline:
  if (/\b(?:within|in)\s*(?:two|2)\s*months?\b/i.test(s) || /\b(?:two|2)\s*months?\b/i.test(s)) {
    extracted.timeline = 'within_2_months';
    extracted.purchase_timeline = 'within_2_months';
  } else if (/\b(?:within|in)\s*(?:30|thirty)\s*days?\b/i.test(s) || /\b(?:asap|immediately|this month)\b/i.test(s)) {
    extracted.timeline = 'within_30_days';
    extracted.purchase_timeline = 'within_30_days';
  } else if (/\b(?:31\s*(?:to|-)\s*90|90)\s*days?\b/i.test(s) || /\b(?:within|in)\s*3\s*months?\b/i.test(s)) {
    extracted.timeline = '31_to_90_days';
    extracted.purchase_timeline = '31_to_90_days';
  } else if (/\b(?:3\s*(?:to|-)\s*6|three\s*to\s*six)\s*months?\b/i.test(s)) {
    extracted.timeline = '3_to_6_months';
    extracted.purchase_timeline = '3_to_6_months';
  } else if (/\b(?:6\s*(?:to|-)\s*12|six\s*to\s*twelve)\s*months?\b/i.test(s)) {
    extracted.timeline = '6_to_12_months';
    extracted.purchase_timeline = '6_to_12_months';
  } else if (/\b(?:over\s*(?:a|1)\s*year|over\s*12\s*months?|later)\b/i.test(s)) {
    extracted.timeline = 'over_12_months';
    extracted.purchase_timeline = 'over_12_months';
  }

  // Phone:
  const phoneMatch = s.match(/\b(?:\+?1[-.\s]?)?\(?([2-9]\d{2})\)?[-.\s]?(\d{3})[-.\s]?(\d{4})\b/);
  if (phoneMatch) {
    extracted.phone = `+1${phoneMatch[1]}${phoneMatch[2]}${phoneMatch[3]}`;
  }

  // Name:
  const nameMatch = s.match(/\b(?:my name is|name is)\s+([A-Za-z]+(?:\s+[A-Za-z]+)?)\b/i)
    || s.match(/\b(?:this is)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/);
  if (nameMatch) {
    const rawName = nameMatch[1].trim();
    if (!/^(looking|ready|interested|trying|calling|texting|here|buying|selling|a|the)$/i.test(rawName) || rawName.includes(' ')) {
      extracted.full_name = rawName;
      extracted.name = rawName;
    }
  }

  // Appointment:
  if (/\b(?:book (?:an? )?appointment|schedule (?:an? )?(?:appointment|showing|tour|consultation)|set (?:an? )?appointment|tour (?:the|this|a)?\s*(?:home|house|property)|viewing|reach out to me|call me (?:on|at)?|appointment)\b/i.test(s)) {
    extracted.appointment_requested = true;
    extracted.wants_appointment = true;
    extracted.decision_readiness = 'ready_for_viewing';
  }

  const timeMatch = s.match(/\b(?:this\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today)(?:\s+at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?\b/i)
    || s.match(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i);
  if (timeMatch) {
    extracted.appointment_time = timeMatch[0].trim();
  }

  // Budget (strip phone number first so digits like 214-555 are not parsed as budget range):
  const budgetString = s.replace(/\b(?:\+?1[-.\s]?)?\(?[2-9]\d{2}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, ' ');
  const parseNum = (v) => {
    if (!v) return null;
    const str = String(v).trim();
    if (/k$/i.test(str)) return Number(str.replace(/k$/i, '')) * 1000;
    const n = Number(str.replace(/[$,\s]/g, ''));
    return Number.isFinite(n) ? n : null;
  };

  const numPat = '(?:\\d{1,3}(?:,\\d{3})+|\\d+k|\\d{3,9})';
  const rangeRegex = new RegExp(`(?:budget\\s*(?:is|of)?\\s*)?\\$?\\s*(${numPat})\\s*(?:to|-|–)\\s*\\$?\\s*(${numPat})`, 'i');
  const rangeMatch = budgetString.match(rangeRegex);
  if (rangeMatch) {
    extracted.budget_min = parseNum(rangeMatch[1]);
    extracted.budget_max = parseNum(rangeMatch[2]);
  } else {
    const singleBudget = budgetString.match(new RegExp(`(?:\\b(?:budget\\s*(?:is|of|around)?|around|about|approx(?:imately)?|under|up to|max(?:imum)?\\s*(?:budget)?\\s*(?:of)?)\\s*[:=]?\\s*)\\$?\\s*(${numPat})\\b`, 'i'))
      || budgetString.match(new RegExp(`\\$?\\s*(${numPat})\\s*(?:(?:monthly\\s+)?budget|max)\\b`, 'i'))
      || budgetString.match(new RegExp(`(?:monthly\\s+budget\\s*(?:is|of)?\\s*[:=]?\\s*)\\$?\\s*(${numPat})\\b`, 'i'))
      || budgetString.match(new RegExp(`\\$?\\s*(${numPat})\\s*(?:monthly|per month|\\/mo|\\/month)\\b`, 'i'));
    if (singleBudget) {
      extracted.budget_max = parseNum(singleBudget[1]);
    }
  }

  // Worth / sell price:
  const worthMatch = s.match(/worth\s*(?:about|around)?\s*\$?\s*(\d{3,7}(?:,\d{3})*|\d+k)\b/i);
  if (worthMatch) {
    extracted.estimated_value = parseNum(worthMatch[1]);
    extracted.expected_selling_price = parseNum(worthMatch[1]);
  }

  // Rent / expected rent:
  const rentMatch = s.match(/(?:for|rent\s*(?:of)?|renting\s*for)\s*\$?\s*(\d{2,5}(?:,\d{3})*)\s*(?:a\s+month|\/mo|\/month|monthly)?\b/i);
  if (rentMatch && (extracted.lead_intent === 'RENT_OUT' || hasRentOut)) {
    extracted.expected_rent = parseNum(rentMatch[1]);
  }

  // Financial readiness:
  if (/\b(?:pre-?approved|pre-?approval)\b/i.test(s)) extracted.financial_readiness = 'preapproved';
  else if (/\b(?:cash\s*(?:ready|buyer)|paying\s*cash|all\s*cash)\b/i.test(s)) extracted.financial_readiness = 'cash_ready';
  else if (/\b(?:proof\s*of\s*funds)\b/i.test(s)) extracted.financial_readiness = 'proof_of_funds';
  else if (/\b(?:planning\s*financing|need\s*financing)\b/i.test(s)) extracted.financial_readiness = 'planning_financing';

  return extracted;
}

module.exports = {
  BUYING_INTENTS,
  TIMELINES,
  sanitizePropertyType,
  sanitizeCustomerFacts,
  mergeCustomerFacts,
  extractDeterministicFacts,
  shouldHandoffQualification,
  persistCustomerFacts,
  coreFactCount,
  requiredFieldsFor,
};
