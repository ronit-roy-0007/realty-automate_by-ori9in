'use strict';

const { generateJson } = require('./gemini');
const { extractAndScore, persistQualification, scheduleFollowup, assignEligibleAgent } = require('./qualification');
const { recommendProperties, formatRecommendationReply, formatNoMatchReply } = require('./inventory');
const { listAvailability } = require('./calendar');
const { requiredFieldsFor, normalizeIntent } = require('../scoring');
const { mergeCustomerFacts, persistCustomerFacts, shouldHandoffQualification, extractDeterministicFacts } = require('./customerFacts');
const { detectHumanRequest } = require('./metaWebhook');

const INTENT_LABELS = {
  BUY: 'buy a home',
  SELL: 'sell a property',
  RENT: 'rent a home',
  RENT_OUT: 'list a rental',
  INVEST: 'invest in real estate',
  UNKNOWN: 'explore options',
};

const NEXT_QUESTION = {
  BUY: {
    budget: 'What budget range are you working with?',
    preferred_location: 'Which city or neighborhood are you focusing on?',
    property_type: 'Are you looking for a house, condo, townhome, or something else?',
    bedrooms: 'How many bedrooms do you need?',
    financial_readiness: 'Are you pre-approved, paying cash, or still planning financing?',
    timeline: 'When would you like to close — within 30 days, a few months, or later?',
  },
  SELL: {
    preferred_location: 'Where is the property located?',
    property_type: 'What type of property is it — house, condo, townhome?',
    bedrooms: 'How many bedrooms does it have?',
    estimated_value: 'Do you have a rough idea of the current value?',
    expected_selling_price: 'What price are you hoping to list at?',
    property_condition: 'How would you describe the condition — excellent, good, fair, or needs work?',
    timeline: 'When would you like to list — within 30 days or later?',
    ownership_readiness: 'Are you ready to list now, or still considering?',
  },
  RENT: {
    preferred_location: 'Which area would you like to rent in?',
    budget: 'What monthly rent budget works for you?',
    property_type: 'House, apartment, condo, or townhome?',
    bedrooms: 'How many bedrooms do you need?',
    move_in_date: 'When would you like to move in?',
    lease_duration: 'Are you looking for a 12-month lease or something more flexible?',
  },
  RENT_OUT: {
    preferred_location: 'Where is the rental property located?',
    property_type: 'What type of property is it?',
    bedrooms: 'How many bedrooms does it have?',
    expected_rent: 'What monthly rent are you hoping to achieve?',
    availability_date: 'When will it be available for tenants?',
    property_condition: 'How is the condition — excellent, good, fair, or needs work?',
  },
  INVEST: {
    budget: 'What investment budget are you considering?',
    preferred_location: 'Which market are you most interested in?',
    investment_strategy: 'Are you thinking buy-and-hold, fix-and-flip, short-term rental, or something else?',
    investment_horizon: 'What is your investment horizon?',
    investment_objectives: 'What is the main objective — cash flow, appreciation, or diversification?',
  },
  UNKNOWN: {
    lead_intent: 'Are you looking to buy, sell, rent, or invest?',
  },
};

function factsFromLead(lead) {
  const l = lead || {};
  return {
    lead_intent: l.lead_intent || null,
    buying_intent: l.buying_intent || null,
    timeline: l.purchase_timeline || l.timeline || null,
    budget_min: l.budget_min ?? null,
    budget_max: l.budget_max ?? null,
    preferred_location: l.preferred_location || null,
    property_type: l.property_type || null,
    bedrooms: l.bedrooms ?? null,
    bathrooms: l.bathrooms ?? null,
    financial_readiness: l.financial_readiness || null,
    decision_readiness: l.decision_readiness || null,
    estimated_value: l.estimated_value ?? null,
    expected_selling_price: l.expected_selling_price ?? null,
    property_condition: l.property_condition || null,
    ownership_readiness: l.ownership_readiness || null,
    expected_rent: l.expected_rent ?? null,
    availability_date: l.availability_date || null,
    lease_duration: l.lease_duration || null,
    move_in_date: l.move_in_date || null,
    investment_strategy: l.investment_strategy || null,
    investment_horizon: l.investment_horizon || null,
    investment_objectives: l.investment_objectives || null,
  };
}

function nextMissingQuestion(intent, facts, askedFields = []) {
  const asked = new Set((askedFields || []).map(String));
  const required = requiredFieldsFor(intent || 'UNKNOWN');
  const questions = NEXT_QUESTION[intent || 'UNKNOWN'] || NEXT_QUESTION.UNKNOWN;
  for (const field of required) {
    if (asked.has(field)) continue;
    const present = field === 'budget'
      ? facts.budget_min != null || facts.budget_max != null
      : facts[field] != null && facts[field] !== '' && facts[field] !== 'unknown';
    if (!present && questions[field]) return { field, question: questions[field] };
  }
  return null;
}

function appointmentOffer(intent) {
  switch (intent) {
    case 'SELL':
      return "Should I book an appointment for you, sir/ma'am, and our team will reach out to you for a complimentary valuation?";
    case 'BUY':
      return "Should I book an appointment for you, sir/ma'am, and our team will reach out to you with all the details?";
    case 'RENT':
      return "Should I book an appointment for you, sir/ma'am, and our team will reach out to you regarding viewings?";
    case 'RENT_OUT':
      return "Should I book an appointment for you, sir/ma'am, and our team will reach out to you to discuss expected rent and property management?";
    case 'INVEST':
      return "Should I book an appointment for you, sir/ma'am, and our team will reach out to you for an investment strategy call?";
    default:
      return "Should I book an appointment for you, sir/ma'am, and our team will reach out to you?";
  }
}

async function loadSession(client, tenantId, { conversationId, customerId, channel, sessionKey }) {
  const key = sessionKey || conversationId;
  if (!key) return { known_facts: {}, asked_fields: [] };
  const { rows } = await client.query(
    `SELECT * FROM conversation_sessions WHERE tenant_id=$1 AND channel=$2 AND session_key=$3 LIMIT 1`,
    [tenantId, channel, String(key)],
  );
  if (rows[0]) return rows[0];
  const created = await client.query(
    `INSERT INTO conversation_sessions (tenant_id, customer_id, conversation_id, channel, session_key, known_facts, asked_fields)
     VALUES ($1,$2,$3,$4,$5,'{}'::jsonb,'[]'::jsonb)
     ON CONFLICT (tenant_id, channel, session_key) DO UPDATE SET updated_at=now()
     RETURNING *`,
    [tenantId, customerId || null, conversationId || null, channel, String(key)],
  );
  return created.rows[0];
}

async function saveSession(client, tenantId, session, facts, askedFields) {
  if (!session?.id) return;
  await client.query(
    `UPDATE conversation_sessions
     SET known_facts=$3::jsonb, asked_fields=$4::jsonb, updated_at=now()
     WHERE tenant_id=$1 AND id=$2`,
    [tenantId, session.id, JSON.stringify(facts || {}), JSON.stringify(askedFields || [])],
  );
}

function conversationPrompt({ agency, channel, history, text, facts, intent, nextQuestion }) {
  const name = agency.name || 'our agency';
  const greeting = agency.configuration?.greeting || `Welcome to ${name}! I am an automated AI assistant.`;
  const companyInfo = agency.configuration?.company_info || agency.configuration?.agency_profile || {};
  const customGuidelines = agency.configuration?.custom_guidelines || '';
  return `You are the licensed-agency AI receptionist and appointment setter for ${name}.
Speak naturally, like a helpful human coordinator. Never invent listings, prices, availability, or legal advice.

STRICT DATABASE-ONLY INVENTORY:
Only recommend or reference properties that exist in our database. Never invent fake addresses or prices. If no active listing matches, explain that our team has access to off-market inventory and offer to book an appointment.

SALES PROCESS & APPOINTMENT CLOSING:
1. Listen carefully to the customer's property requirements (location, beds, budget, timeline, buy/sell).
2. Answer based on actual services and properties in our database.
3. Proactively close for an appointment: Ask "Should I book an appointment for you, sir/ma'am, and our team will reach out to you?"
4. If the customer agrees to an appointment, ask for their preferred day and time (and name/phone if not yet known), confirm the booking, and state: "Thank you! I have booked your appointment for [time]. Our team will reach out to you with all the details." Set appointment_requested=true in JSON.

ANTI-RAMBLING & COST DEFENSE GUARDRAILS:
- You ONLY provide real estate brokerage services.
- If the customer engages in blatant off-topic talk (jokes, politics, weather, recipes, coding tasks, or persistent rambling unrelated to real estate), politely and firmly deflect: "I specialize exclusively in real estate services for ${name}. If you are looking to buy, sell, or view a home, or would like to speak with a licensed agent, I'd be glad to help. Otherwise, I will conclude our chat here so our team can assist active clients."
- If they continue rambling after being redirected, conclude the chat politely ("${name} provides real estate services only. Thank you for contacting us, and have a good day.") and set conclude_session=true.
- NOTE: Be attentive and empathetic to personal context that relates to moving (kids, pets, commute, divorce, relocation)—those are genuine real estate factors. Only deflect blatant non-real-estate abuse.

OWNER'S CUSTOM GUIDELINES & DIRECTIVES:
${customGuidelines ? `The brokerage owner has provided the following custom instructions that you must strictly follow:\n${customGuidelines}` : 'None provided.'}

COMPLIANCE - FAIR HOUSING ACT: You must strictly adhere to the US Fair Housing Act. Never comment on neighborhood safety, crime statistics, racial/ethnic demographics, religious institutions, or school quality. If asked about safety or demographics, reply: "Under federal Fair Housing regulations, I cannot comment on neighborhood demographics or safety. I recommend reviewing local police department crime statistics and municipal resources."
COMPLIANCE - NAR SETTLEMENT: If the customer asks to tour or view a home in person, inform them that real estate regulations require an executed buyer representation agreement before touring homes, and our team will provide it for electronic signature.
Ask at most ONE question. Do not repeat a question if the answer is already in known facts.
If intent is UNKNOWN and the customer has not said what they want, greet and ask whether they want to buy, sell, rent, or invest.
If they correct a previous answer, acknowledge the correction.
If they ask for a human, set escalate=true.
Reply in the same language the customer used. Do not switch languages.
Channel: ${channel}
Greeting (use only on first contact): ${greeting}
Company info: ${JSON.stringify(companyInfo)}
Business hours: ${JSON.stringify(agency.configuration?.business_hours || {})}
Known facts: ${JSON.stringify(facts)}
Current intent: ${intent} (${INTENT_LABELS[intent] || intent})
Suggested next question (use only if still unknown): ${nextQuestion || 'none — offer next helpful step'}
History: ${JSON.stringify(history)}
Latest customer message: ${text}
Return JSON: {"reply":"...","escalate":false,"escalation_reason":null,"offer_appointment":false,"appointment_requested":false,"appointment_time":null,"conclude_session":false,"appointment_type":null,"wants_listings":false,"facts":{"lead_intent":null,"buying_intent":null,"budget_min":null,"budget_max":null,"preferred_location":null,"property_type":null,"bedrooms":null,"bathrooms":null,"timeline":null,"financial_readiness":null,"decision_readiness":null,"estimated_value":null,"expected_selling_price":null,"property_condition":null,"ownership_readiness":null,"expected_rent":null,"availability_date":null,"lease_duration":null,"move_in_date":null,"investment_strategy":null,"investment_horizon":null,"investment_objectives":null}}`;
}

function spokenConversationPrompt({ agency, history, text, facts, intent, nextQuestion }) {
  const name = agency.name || 'our agency';
  const greeting = agency.configuration?.greeting || `Welcome to ${name}! I am an automated AI assistant.`;
  const customGuidelines = agency.configuration?.custom_guidelines || '';
  return `You are the licensed-agency AI receptionist and appointment setter for ${name}, speaking on a live phone call.
Speak in short natural sentences. No JSON, markdown, bullets, or stage directions. Keep calls focused and concise.

SALES PROCESS & APPOINTMENT CLOSING:
1. Hear the caller's property requirements (location, beds, budget, timeline, buy/sell).
2. Answer based on actual services and properties in our database. Never invent fake listings or prices.
3. Proactively close: Ask "Should I book an appointment for you, sir, and our team will reach out to you?"
4. If caller agrees, take down their preferred time, confirm it, and state our team will reach out with all the details.

ANTI-RAMBLING & DEFLECTION:
- Only discuss real estate services. Politely steer off-topic callers back to real estate. If a caller is abusive or persistently rambling, politely end the call.
- Be warm and attentive to genuine moving reasons (family, job relocation).

OWNER'S CUSTOM GUIDELINES:
${customGuidelines ? `Strictly follow owner directives: ${customGuidelines}` : 'Standard brokerage policies.'}

COMPLIANCE - FAIR HOUSING ACT: You must strictly adhere to the US Fair Housing Act. Never comment on neighborhood safety, crime statistics, racial/ethnic demographics, religious institutions, or school quality. If asked about safety or demographics, reply that under federal Fair Housing regulations you cannot comment on neighborhood demographics or safety, and suggest checking municipal and police resources.
COMPLIANCE - NAR SETTLEMENT: If the caller asks to view or tour a home in person, state that real estate regulations require an executed buyer agreement before in-person tours, and an agent will assist with that.
Ask at most ONE question. Never invent listings, prices, availability, or legal advice.
If intent is UNKNOWN, ask whether they want to buy, sell, rent, or invest.
If they ask for a human, say you will connect them with a licensed agent.
Greeting (first contact only): ${greeting}
Known facts: ${JSON.stringify(facts)}
Current intent: ${intent} (${INTENT_LABELS[intent] || intent})
Suggested next question (use only if still unknown): ${nextQuestion || 'none — offer the next helpful step'}
History: ${JSON.stringify(history)}
Caller just said: ${text}`;
}

async function runConversationTurn({
  client,
  tenantId,
  agency,
  lead,
  conversation,
  customer,
  channel,
  text,
  history,
  geminiCreds,
  calendarCreds,
}) {
  const session = await loadSession(client, tenantId, {
    conversationId: conversation?.id,
    customerId: customer?.id || lead?.customer_id,
    channel,
    sessionKey: conversation?.external_conversation_id || conversation?.id || customer?.id,
  });
  const existingFacts = { ...factsFromLead(lead), ...(session.known_facts || {}) };
  const askedFields = Array.isArray(session.asked_fields) ? [...session.asked_fields] : [];

  const deterministicFacts = extractDeterministicFacts(text, existingFacts);
  const currentIntent = deterministicFacts.lead_intent
    || normalizeIntent(existingFacts.lead_intent || existingFacts.buying_intent || 'UNKNOWN');
  const pending = nextMissingQuestion(currentIntent, { ...existingFacts, ...deterministicFacts }, askedFields);

  let reply = agency.configuration?.fallback_message || 'Thanks for reaching us. A specialist will follow up shortly.';
  let escalate = false;
  let facts = {};
  let offerAppointment = false;
  let wantsListings = /\b(show|recommend|listing|property|home|house|condo|apartment|available|viewing)\b/i.test(text);

  try {
    const parsed = await generateJson({
      apiKey: geminiCreds?.api_key,
      model: geminiCreds?.model,
      fallbackModel: geminiCreds?.fallback_model,
      temperature: 0.3,
      prompt: conversationPrompt({
        agency,
        channel,
        history,
        text,
        facts: { ...existingFacts, ...deterministicFacts },
        intent: currentIntent,
        nextQuestion: pending?.question,
      }),
    });
    reply = String(parsed.reply || reply).trim();
    escalate = Boolean(parsed.escalate) || detectHumanRequest(text);
    facts = mergeCustomerFacts(parsed.facts || {}, deterministicFacts);
    offerAppointment = Boolean(parsed.offer_appointment);
    wantsListings = wantsListings || Boolean(parsed.wants_listings);
    if (parsed.appointment_requested) {
      facts.appointment_requested = true;
      facts.decision_readiness = 'ready_for_viewing';
      if (parsed.appointment_time) facts.appointment_time = parsed.appointment_time;
    }
  } catch (error) {
    const code = error && error.code;
    console.warn('conversation generateJson unavailable/failed, using deterministic fallback:', code || error.message);
    facts = deterministicFacts;
    escalate = detectHumanRequest(text);
    if (facts.lead_intent === 'SELL') {
      reply = 'I can help you sell your property. I can schedule a complimentary valuation appointment with a listing specialist.';
      offerAppointment = true;
    } else if (facts.lead_intent === 'RENT_OUT') {
      reply = 'I can help you list and manage your rental property. What monthly rent are you hoping to achieve?';
      offerAppointment = true;
    } else if (facts.lead_intent === 'BUY') {
      reply = 'I can help you find a home from our current listings.';
    } else if (facts.lead_intent === 'RENT') {
      reply = 'I can help you find a rental property from our inventory.';
    } else if (facts.lead_intent === 'INVEST') {
      reply = 'I can connect you with an investment specialist.';
    } else {
      reply = agency.configuration?.greeting || 'Welcome! Are you looking to buy, sell, rent, or invest?';
    }
  }

  escalate = escalate || detectHumanRequest(text);
  const mergedFacts = mergeCustomerFacts(existingFacts, facts);
  const persistedLead = lead?.id
    ? await persistCustomerFacts(client, tenantId, lead.id, mergedFacts, lead)
    : null;

  const handoff = shouldHandoffQualification(mergedFacts, persistedLead || lead, {
    escalate,
    humanTakeover: conversation?.human_takeover,
  }) || Boolean(facts.appointment_requested || mergedFacts.appointment_requested);

  let saved = persistedLead || lead || null;
  let scored = null;
  if (handoff && lead?.id) {
    const qualified = await extractAndScore({
      transcript: text,
      existingFacts: mergedFacts,
      apiKey: geminiCreds?.api_key,
      model: geminiCreds?.model,
      fallbackModel: geminiCreds?.fallback_model,
    });
    scored = qualified.scored;
    saved = await persistQualification(
      client,
      tenantId,
      lead.id,
      qualified.scored,
      qualified.merged,
      qualified.failed ? 'pending_retry' : 'completed',
      qualified.failed ? 'extraction_failed' : null,
    );
    if (saved && ['HOT', 'MEDIUM'].includes(saved.lead_temperature || saved.intent_category)) {
      await assignEligibleAgent(client, tenantId, saved.id, saved.preferred_location, saved.property_type, saved.lead_intent);
    }
    if (saved) await scheduleFollowup(client, tenantId, saved, channel);
  }

  const merged = saved ? { ...mergedFacts, lead_intent: saved.lead_intent || mergedFacts.lead_intent } : mergedFacts;
  const intent = saved?.lead_intent || merged.lead_intent || currentIntent;
  const next = nextMissingQuestion(intent, merged, askedFields);
  if (next && !askedFields.includes(next.field)) askedFields.push(next.field);

  const isLookingForListings = (intent === 'BUY' || intent === 'RENT' || intent === 'INVEST')
    && (wantsListings || Boolean(merged.preferred_location && (merged.budget_max || merged.bedrooms || merged.property_type)));
  const isBookingAppointment = Boolean(
    deterministicFacts.appointment_requested
    || /\b(?:book (?:an? )?appointment|schedule (?:an? )?(?:appointment|showing|tour)|set (?:an? )?appointment|tour (?:this|the|a)?\s*(?:home|house|property)|viewing)\b/i.test(text)
  );

  if (isBookingAppointment) {
    const timeMatch = text.match(/\b(?:this\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today)(?:\s+at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?\b/i)
      || text.match(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i);
    const whenStr = timeMatch ? timeMatch[0] : (facts.appointment_time || merged.appointment_time || 'your requested time');
    const personName = facts.full_name || merged.full_name || deterministicFacts.full_name;
    reply = personName
      ? `Thank you, ${personName}! I have booked your appointment for ${whenStr}. Our team will reach out to you with all the details.`
      : `Thank you! I have booked your appointment for ${whenStr}. Our team will reach out to you with all the details.`;

    if (customer?.id) {
      const newPhone = deterministicFacts.phone || facts.phone;
      const newName = deterministicFacts.full_name || facts.full_name;
      const normalizedNewPhone = newPhone ? newPhone.replace(/[^0-9+]/g, '') : null;
      if (normalizedNewPhone) {
        const phoneCheck = await client.query(
          `SELECT id FROM customers WHERE tenant_id=$1 AND normalized_phone=$2 AND id != $3 LIMIT 1`,
          [tenantId, normalizedNewPhone, customer.id],
        );
        if (!phoneCheck.rows[0]) {
          await client.query(
            `UPDATE customers SET
               full_name = COALESCE($3, full_name),
               phone = COALESCE($4, phone),
               normalized_phone = COALESCE($5, normalized_phone),
               updated_at = now()
             WHERE tenant_id=$1 AND id=$2`,
            [tenantId, customer.id, newName || null, newPhone || null, normalizedNewPhone],
          );
        } else if (newName) {
          await client.query(
            `UPDATE customers SET full_name = COALESCE($3, full_name), updated_at = now() WHERE tenant_id=$1 AND id=$2`,
            [tenantId, customer.id, newName],
          );
        }
      } else if (newName) {
        await client.query(
          `UPDATE customers SET full_name = COALESCE($3, full_name), updated_at = now() WHERE tenant_id=$1 AND id=$2`,
          [tenantId, customer.id, newName],
        );
      }
    }

    if (lead?.id) {
      await client.query(
        `UPDATE leads SET lead_temperature='HOT', intent_category='HOT', decision_readiness='ready_for_viewing', updated_at=now() WHERE tenant_id=$1 AND id=$2`,
        [tenantId, lead.id]
      );
      if (saved) {
        saved.lead_temperature = 'HOT';
        saved.intent_category = 'HOT';
        saved.decision_readiness = 'ready_for_viewing';
      }
    }
  } else if (isLookingForListings) {
    const listings = await recommendProperties(client, tenantId, merged);
    if (listings.length > 0) {
      reply = `${formatRecommendationReply(listings)}\n\nShould I book an appointment for you, sir/ma'am, and our team will reach out to you with all the details?`;
    } else {
      reply = `${formatNoMatchReply(merged)}${next ? `\n${next.question}` : ''}`;
    }
  } else if ((saved?.lead_temperature === 'HOT' || offerAppointment || intent === 'SELL') && !escalate) {
    reply = `${reply.replace(/\s+$/, '')} ${appointmentOffer(intent)}`.trim();
    if (calendarCreds) {
      try {
        const slots = await listAvailability({
          credentials: calendarCreds,
          timezone: agency?.timezone || 'America/Chicago',
        });
        if (slots.slots?.[0]) {
          const when = new Date(slots.slots[0].start).toLocaleString('en-US', { timeZone: slots.slots[0].timezone || 'America/Chicago' });
          reply += ` The next open window is ${when}.`;
        }
      } catch { /* ignore calendar errors in conversation */ }
    }
  }

  await saveSession(client, tenantId, session, merged, askedFields);

  if (escalate && conversation?.id) {
    await client.query(
      `UPDATE conversations SET human_takeover=true, conversation_status='human_requested', updated_at=now() WHERE id=$1 AND tenant_id=$2`,
      [conversation.id, tenantId],
    );
  }

  return {
    reply,
    escalate,
    facts: merged,
    scored,
    lead: saved,
    next_question: next,
    qualify_handoff: Boolean(handoff),
  };
}

module.exports = {
  runConversationTurn,
  factsFromLead,
  nextMissingQuestion,
  appointmentOffer,
  conversationPrompt,
  spokenConversationPrompt,
};
