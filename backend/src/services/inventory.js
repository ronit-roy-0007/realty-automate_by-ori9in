'use strict';

const { sanitizePropertyType } = require('./customerFacts');

async function recommendProperties(client, tenantId, facts = {}, limit = 8) {
  if (!client || !tenantId) return [];

  const intentRaw = String(facts.lead_intent || facts.buying_intent || '').trim();
  const intent = intentRaw.toUpperCase();
  // Never assume BUY when intent is missing or unrecognized. Sellers and landlords
  // need a service workflow, not property recommendations.
  if (!['BUY', 'BUYING', 'BUYER', 'BUY_HOME', 'RENT', 'RENTING', 'TENANT', 'INVEST', 'INVESTOR'].includes(intent)) {
    return [];
  }

  const rawLocation = facts.preferred_location || facts.city || facts.location || null;
  let city = null;
  let state = null;
  if (rawLocation) {
    const parts = String(rawLocation).split(',').map((p) => p.trim()).filter(Boolean);
    city = parts[0] || null;
    state = parts[1] || null;
  }

  const rawType = facts.property_type || null;
  const propertyType = rawType ? sanitizePropertyType(rawType) : null;
  const minPrice = facts.budget_min != null ? Number(facts.budget_min) : null;
  const maxPrice = facts.budget_max != null ? Number(facts.budget_max) : null;
  const bedrooms = facts.bedrooms != null ? Number(facts.bedrooms) : null;
  const bathrooms = facts.bathrooms != null ? Number(facts.bathrooms) : null;

  // Transaction type and its verification flag are required source-of-truth fields.
  // If migrations 016/017 are missing, fail closed rather than guessing from price/name.
  const colCheck = await client.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name='properties'
       AND column_name IN ('transaction_type', 'transaction_type_verified')
     GROUP BY table_schema, table_name
     HAVING count(DISTINCT column_name) = 2 LIMIT 1`,
  );
  if (!colCheck.rows?.[0]) return [];

  const txFilter = intent === 'RENT' || intent === 'RENTING' || intent === 'TENANT'
    ? `AND p.transaction_type IN ('for_rent', 'rent', 'both')`
    : `AND p.transaction_type IN ('for_sale', 'sale', 'both')`;

  // Hard constraints filtering query
  const querySql = `
    SELECT p.id, p.tenant_id, p.property_name, p.external_listing_id, p.property_type,
           p.address, p.city, p.state, p.price, p.bedrooms, p.bathrooms,
           p.square_feet, p.year_built, p.hoa_fee, p.mls_id, p.listing_broker_name,
           p.availability_status, p.listing_url, p.description, p.transaction_type, p.transaction_type_verified
    FROM properties p
    WHERE p.tenant_id = $1
      AND p.archived_at IS NULL
      AND p.transaction_type_verified = true
      AND p.availability_status = 'available'
      ${txFilter}
      AND ($2::text IS NULL OR p.city ILIKE '%'||$2||'%' OR p.address ILIKE '%'||$2||'%' OR concat_ws(', ', p.city, p.state) ILIKE '%'||$2||'%')
      AND ($3::text IS NULL OR p.state ILIKE $3)
      AND ($4::text IS NULL OR p.property_type = $4)
      AND ($5::numeric IS NULL OR p.price >= $5)
      AND ($6::numeric IS NULL OR p.price <= $6)
      AND ($7::numeric IS NULL OR p.bedrooms >= $7)
      AND ($8::numeric IS NULL OR p.bathrooms >= $8)
    ORDER BY p.price ASC NULLS LAST, p.id ASC
    LIMIT 50
  `;

  const { rows } = await client.query(querySql, [
    tenantId,
    city,
    state,
    propertyType,
    minPrice,
    maxPrice,
    bedrooms,
    bathrooms,
  ]);

  // Deduplication using stable property IDs and external listing IDs
  const seenIds = new Set();
  const seenSignatures = new Set();
  const candidates = [];

  for (const row of rows) {
    if (seenIds.has(row.id)) continue;
    seenIds.add(row.id);

    // Signature based on external listing ID or name + city + address
    const sig = row.external_listing_id
      ? `ext:${String(row.external_listing_id).trim().toLowerCase()}`
      : `${String(row.property_name || '').trim().toLowerCase()}|${String(row.city || '').trim().toLowerCase()}|${String(row.address || '').trim().toLowerCase()}`;

    if (seenSignatures.has(sig)) continue;
    seenSignatures.add(sig);

    // Relevance scoring for properties passing hard constraints
    let score = 50;
    if (maxPrice && row.price) {
      const priceNum = Number(row.price);
      if (priceNum <= maxPrice) {
        const ratio = priceNum / maxPrice;
        score += Math.round(ratio * 25);
      }
    }
    if (bathrooms && row.bathrooms != null && Number(row.bathrooms) === bathrooms) {
      score += 15;
    }
    if (city && row.city && row.city.toLowerCase() === city.toLowerCase()) {
      score += 15;
    }
    if (propertyType && row.property_type === propertyType) {
      score += 10;
    }

    candidates.push({
      ...row,
      relevance_score: score,
      match_reason: 'Verified match satisfying all customer requirements from live inventory.',
    });
  }

  // Deterministic ordering: relevance score descending, price ascending, ID ascending
  candidates.sort((a, b) => {
    if (b.relevance_score !== a.relevance_score) return b.relevance_score - a.relevance_score;
    const priceA = a.price != null ? Number(a.price) : 0;
    const priceB = b.price != null ? Number(b.price) : 0;
    if (priceA !== priceB) return priceA - priceB;
    return String(a.id).localeCompare(String(b.id));
  });

  return candidates.slice(0, limit);
}

function formatRecommendationReply(listings) {
  if (!listings || !listings.length) {
    return 'I checked our current inventory and do not have a verified match yet. A licensed agent can review additional options with you.';
  }
  const lines = listings.slice(0, 3).map((item, index) => {
    const price = item.price ? `$${Number(item.price).toLocaleString('en-US')}` : 'price on request';
    const beds = item.bedrooms != null ? `${Number(item.bedrooms).toFixed(1).replace(/\.0$/, '')} bd` : '';
    const baths = item.bathrooms != null ? `${Number(item.bathrooms).toFixed(1).replace(/\.0$/, '')} ba` : '';
    const loc = [item.address, item.city, item.state].filter(Boolean).join(', ');
    return `${index + 1}. ${item.property_name} (${item.availability_status}) — ${[loc, beds, baths, price].filter(Boolean).join(' · ')}`;
  });
  return `Here are verified listings from our inventory:\n${lines.join('\n')}\nI can also connect you with an agent to book a viewing.`;
}

function formatNoMatchReply(facts = {}) {
  const parts = [];
  const beds = facts.bedrooms != null ? `${Number(facts.bedrooms).toFixed(1).replace(/\.0$/, '')}-bedroom` : '';
  const type = facts.property_type ? (facts.property_type === 'single_family' ? 'house' : facts.property_type) : 'property';
  if (beds || type !== 'property') {
    const desc = [beds, type].filter(Boolean).join(' ');
    parts.push(`a ${desc}`);
  }
  if (facts.preferred_location) {
    const loc = String(facts.preferred_location).replace(/,.*$/, '').trim();
    parts.push(`in ${loc}`);
  }
  if (facts.budget_max) {
    parts.push(`within a $${Number(facts.budget_max).toLocaleString('en-US')} budget`);
  }
  const timelineDesc = {
    within_2_months: 'with a move planned within two months',
    within_30_days: 'with a move planned within 30 days',
    '31_to_90_days': 'with a move planned in the next few months',
    '3_to_6_months': 'with a move planned in 3 to 6 months',
    '6_to_12_months': 'with a move planned later this year',
    over_12_months: 'with a long-term timeline',
  };
  const tl = facts.timeline || facts.purchase_timeline;
  if (tl && timelineDesc[tl]) {
    parts.push(timelineDesc[tl]);
  }

  const criteriaText = parts.length ? ` ${parts.join(' ')}` : '';
  return `I understand you're looking for${criteriaText}. I couldn't find an exact match in our active listings database, but our licensed team has access to off-market inventory and upcoming properties. Should I book an appointment and connect you with an agent, and our team will reach out to you with all the details?`;
}

module.exports = { recommendProperties, formatRecommendationReply, formatNoMatchReply };
