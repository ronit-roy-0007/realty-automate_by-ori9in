// Paste into an n8n Code node in the qualification workflow.
// Input: one item per extracted customer-fact object. Output: scored items.
const FACTOR_MAX = { intent: 25, timeline: 20, budget: 15, requirements: 15, financial_readiness: 15, decision_readiness: 10 };
const INTENT = { buy: 25, sell: 23, rent: 20, property_inquiry: 15, general_inquiry: 5 };
const TIMELINE = { within_30_days: 20, '31_to_90_days': 16, '3_to_6_months': 12, '6_to_12_months': 7, over_12_months: 3 };
const FINANCIAL = { preapproved: 15, proof_of_funds: 15, cash_ready: 13, planning_financing: 7 };
const DECISION = { ready_for_viewing: 10, ready_for_consultation: 8, actively_comparing: 5, researching: 3 };
const text = (v) => typeof v === 'string' && v.trim() ? v.trim() : null;
const number = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

return items.map((item) => {
  const x = item.json || {};
  const unknown = new Set(Array.isArray(x.unknown_fields) ? x.unknown_fields : []);
  const factors = [];
  const add = (name, max, points, evidence) => factors.push({ name, max, points, evidence });
  const intent = text(x.buying_intent);
  if (intent && Object.prototype.hasOwnProperty.call(INTENT, intent)) add('intent', 25, INTENT[intent], [`buying_intent=${intent}`]); else unknown.add('buying_intent');
  const timeline = text(x.timeline);
  if (timeline && Object.prototype.hasOwnProperty.call(TIMELINE, timeline)) add('timeline', 20, TIMELINE[timeline], [`timeline=${timeline}`]); else unknown.add('timeline');
  const min = number(x.budget_min) ? x.budget_min : null;
  const max = number(x.budget_max) ? x.budget_max : null;
  if (min !== null || max !== null) add('budget', 15, min !== null && max !== null && max >= min ? 15 : 10, [`budget=${min ?? '?'}-${max ?? '?'}`]); else unknown.add('budget');
  const requirementFields = [['preferred_location', 5], ['property_type', 4], ['bedrooms', 3], ['bathrooms', 3]];
  let requirementPoints = 0; const requirementEvidence = [];
  for (const [field, points] of requirementFields) { if ((number(x[field]) || text(x[field]))) { requirementPoints += points; requirementEvidence.push(`${field}=provided`); } }
  if (requirementPoints) add('requirements', 15, requirementPoints, requirementEvidence); else unknown.add('requirements');
  const financial = text(x.financial_readiness);
  if (financial && Object.prototype.hasOwnProperty.call(FINANCIAL, financial)) add('financial_readiness', 15, FINANCIAL[financial], [`financial_readiness=${financial}`]); else unknown.add('financial_readiness');
  const decision = text(x.decision_readiness);
  if (decision && Object.prototype.hasOwnProperty.call(DECISION, decision)) add('decision_readiness', 10, DECISION[decision], [`decision_readiness=${decision}`]); else unknown.add('decision_readiness');
  const raw = factors.reduce((sum, f) => sum + f.points, 0);
  const observed = factors.reduce((sum, f) => sum + f.max, 0);
  const coverage = observed / 100;
  const normalized = observed ? (raw / observed) * 100 : 0;
  const score = Math.max(0, Math.min(100, Math.round(normalized * (0.5 + (0.5 * coverage)))));
  const confidence = typeof x.confidence === 'number' ? Math.max(0, Math.min(1, x.confidence)) : 0;
  const insufficient = observed === 0 || coverage < 0.35 || Boolean(x.qualification_failed);
  const provisional = insufficient || coverage < 0.7 || confidence < 0.7 || Boolean(x.needs_human_review) || unknown.size > 0;
  const category = insufficient ? 'PENDING' : score >= 75 ? 'HOT' : score >= 40 ? 'MEDIUM' : 'COLD';
  item.json = { ...x, scoring_version: 'v1', raw_score: raw, intent_score: score, intent_category: category, intent_confidence: confidence, coverage: Number(coverage.toFixed(4)), classification_provisional: provisional, scoring_evidence: [...(Array.isArray(x.evidence) ? x.evidence : []), ...factors.flatMap((f) => f.evidence)], unknown_fields: [...unknown].sort(), factor_breakdown: factors.map(({ name, max, points }) => ({ name, max, points })), clarification_required: provisional };
  return item;
});
