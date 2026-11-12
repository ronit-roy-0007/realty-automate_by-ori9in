const base = $('Prepare conversation prompt').first().json;
const config = base.configuration || {};
const fallback = config.fallback_message || 'I am having trouble responding right now. A team member will contact you shortly.';
const rawInput = $input.first().json || {};
const raw = rawInput.candidates?.[0]?.content?.parts?.[0]?.text
  || (Array.isArray(rawInput.candidates?.[0]?.content?.parts) ? rawInput.candidates[0].content.parts.map((p) => p.text || '').join('') : '');
function detectHuman(text) {
  return /\b(human|agent|person|representative|speak to someone|talk to (a |an )?person|manager|real person|live agent)\b/i.test(String(text || ''));
}
if (!raw || !String(raw).trim()) {
  return [{ json: { ...base, reply: fallback, escalate: true, escalation_reason: 'empty_gemini_response', facts: {} } }];
}
let parsed;
try {
  let text = String(raw).trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  try {
    parsed = JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    parsed = start >= 0 && end > start ? JSON.parse(text.slice(start, end + 1)) : null;
  }
} catch (error) {
  parsed = null;
}
if (!parsed || typeof parsed !== 'object') {
  return [{ json: { ...base, reply: fallback, escalate: true, escalation_reason: 'invalid_gemini_json', facts: {} } }];
}
const reply = String(parsed.reply || '').trim() || fallback;
const escalate = Boolean(parsed.escalate) || detectHuman(base.message_content);
return [{ json: { ...base, reply, escalate, escalation_reason: parsed.escalation_reason || (escalate ? 'customer_requested_human' : null), facts: parsed.facts && typeof parsed.facts === 'object' ? parsed.facts : {} } }];
