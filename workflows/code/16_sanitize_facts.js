const base = $('Parse AI response').first().json;
const extracted = base.facts && typeof base.facts === 'object' ? base.facts : {};
const BUYING = new Set(['buy', 'sell', 'rent', 'rent_out', 'invest', 'property_inquiry', 'general_inquiry']);
const TIMELINES = new Set(['within_30_days', '31_to_90_days', '3_to_6_months', '6_to_12_months', 'over_12_months', 'undecided']);
const PROPERTY = {
  house: 'single_family', home: 'single_family', single_family: 'single_family',
  condo: 'condo', condominium: 'condo', townhome: 'townhome', townhouse: 'townhome',
  apartment: 'apartment', duplex: 'multi_family', multi_family: 'multi_family', land: 'land', commercial: 'commercial',
};
function empty(v) { return v === null || v === undefined || v === '' || v === 'unknown' || v === 'null'; }
function text(v, max) {
  if (empty(v)) return null;
  const s = String(v).trim().replace(/\s+/g, ' ');
  return s && s.length <= max ? s : null;
}
function num(v, min, max) {
  if (empty(v)) return null;
  let n = v;
  if (typeof n === 'string') {
    const cleaned = n.replace(/[$,\s]/g, '');
    if (!cleaned || /[^0-9.]/.test(cleaned)) return null;
    n = Number(cleaned);
  }
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return null;
  return n;
}
function buying(v) {
  if (empty(v)) return null;
  const raw = String(v).trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (BUYING.has(raw)) return raw;
  if (raw === 'buying' || raw === 'purchase') return 'buy';
  if (raw === 'selling' || raw === 'list') return 'sell';
  if (raw === 'rental' || raw === 'tenant') return 'rent';
  if (raw === 'landlord') return 'rent_out';
  if (raw === 'investor') return 'invest';
  return null;
}
function timeline(v) {
  if (empty(v)) return null;
  const raw = String(v).trim().toLowerCase().replace(/[\s-]+/g, '_');
  const aliases = { asap: 'within_30_days', immediately: 'within_30_days', this_month: 'within_30_days', six_months: '3_to_6_months', later: 'over_12_months' };
  const mapped = aliases[raw] || raw;
  return TIMELINES.has(mapped) ? mapped : null;
}
function propertyType(v) {
  const s = text(v, 80);
  if (!s) return null;
  const key = s.toLowerCase().replace(/[_-]+/g, ' ').trim();
  if (PROPERTY[key]) return PROPERTY[key];
  const compact = key.replace(/\s+/g, '_');
  return PROPERTY[compact] || compact;
}
const intentMap = { buy: 'BUY', sell: 'SELL', rent: 'RENT', rent_out: 'RENT_OUT', invest: 'INVEST' };
const buyingIntent = buying(extracted.buying_intent || extracted.lead_intent);
let budgetMin = num(extracted.budget_min, 0, 1e12);
let budgetMax = num(extracted.budget_max, 0, 1e12);
if (budgetMin != null && budgetMax != null && budgetMax < budgetMin) {
  budgetMin = null;
  budgetMax = null;
}
const facts = {
  buying_intent: buyingIntent,
  lead_intent: buyingIntent ? intentMap[buyingIntent] || null : null,
  budget_min: budgetMin,
  budget_max: budgetMax,
  preferred_location: text(extracted.preferred_location, 120),
  property_type: propertyType(extracted.property_type),
  bedrooms: num(extracted.bedrooms, 0, 20),
  bathrooms: num(extracted.bathrooms, 0, 20),
  purchase_timeline: timeline(extracted.purchase_timeline || extracted.timeline),
};
const known = Object.values(facts).filter((v) => v != null && v !== '').length;
const shouldQualify = Boolean(
  facts.lead_intent
  && ['BUY', 'SELL', 'RENT', 'RENT_OUT', 'INVEST'].includes(facts.lead_intent)
  && known >= 3
  && base.human_takeover !== true
  && !base.escalate
);
return [{ json: { ...base, facts, should_qualify: shouldQualify, lead_id: base.lead_id } }];
