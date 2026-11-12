WITH tenant_context AS MATERIALIZED (
  SELECT set_config('app.tenant_id', $1, true) AS configured_tenant
), p AS (
  SELECT $2::jsonb AS v
), evt AS (
  INSERT INTO webhook_events (
    tenant_id, provider, external_event_id, event_type, processing_status, payload_hash, payload_reference
  )
  SELECT
    $1::uuid,
    COALESCE(NULLIF(p.v->>'provider', ''), 'twilio'),
    COALESCE(
      NULLIF(p.v->>'event_id', ''),
      NULLIF(p.v->'message'->>'external_message_id', ''),
      gen_random_uuid()::text
    ),
    COALESCE(NULLIF(p.v->>'event_type', ''), 'inbound_message'),
    'processing',
    encode(digest(COALESCE(p.v::text, ''), 'sha256'), 'hex'),
    '{}'::jsonb
  FROM p
  CROSS JOIN tenant_context
  ON CONFLICT (tenant_id, provider, external_event_id)
  DO UPDATE SET processing_status = 'duplicate'
  RETURNING id, processing_status, event_type, provider, external_event_id
), delivery_upd AS (
  UPDATE messages
  SET delivery_status = COALESCE(NULLIF(p.v->'message'->>'delivery_status', ''), messages.delivery_status)
  FROM p
  WHERE (SELECT event_type FROM evt) = 'delivery_status'
    AND (SELECT processing_status FROM evt) IS DISTINCT FROM 'duplicate'
    AND messages.tenant_id = $1::uuid
    AND messages.external_message_id = NULLIF(p.v->'message'->>'external_message_id', '')
    AND messages.delivery_status <> 'opted_out'
  RETURNING messages.id
), customer_upsert AS (
  INSERT INTO customers (tenant_id, phone, normalized_phone, consent_state, metadata)
  SELECT
    $1::uuid,
    p.v->'message'->>'from',
    p.v->'message'->>'from',
    CASE WHEN (SELECT event_type FROM evt) = 'opt_out'
      THEN jsonb_build_object(COALESCE(p.v->'message'->>'channel', 'whatsapp'), false, 'opted_out_at', now())
      ELSE '{}'::jsonb
    END,
    jsonb_build_object('first_contact_channel', COALESCE(p.v->'message'->>'channel', 'whatsapp'))
  FROM p
  WHERE (SELECT processing_status FROM evt) IS DISTINCT FROM 'duplicate'
    AND (SELECT event_type FROM evt) IS DISTINCT FROM 'delivery_status'
    AND (SELECT event_type FROM evt) IS DISTINCT FROM 'unsupported'
    AND NULLIF(p.v->'message'->>'from', '') IS NOT NULL
  ON CONFLICT (tenant_id, normalized_phone) WHERE normalized_phone IS NOT NULL AND archived_at IS NULL
  DO UPDATE SET
    updated_at = now(),
    phone = COALESCE(customers.phone, EXCLUDED.phone),
    consent_state = CASE
      WHEN EXCLUDED.consent_state ? 'opted_out_at' THEN customers.consent_state || EXCLUDED.consent_state
      ELSE customers.consent_state
    END
  RETURNING id, consent_state
), consent_ins AS (
  INSERT INTO consent_records (tenant_id, customer_id, channel, consent_type, status, source, evidence)
  SELECT
    $1::uuid,
    customer_upsert.id,
    COALESCE(p.v->'message'->>'channel', 'whatsapp'),
    'marketing',
    'opted_out',
    'inbound_keyword',
    '{"keyword":"STOP"}'::jsonb
  FROM customer_upsert
  CROSS JOIN p
  WHERE (SELECT event_type FROM evt) = 'opt_out'
  ON CONFLICT (tenant_id, customer_id, channel, consent_type)
  DO UPDATE SET status = 'opted_out', recorded_at = now()
  RETURNING id
), lead_opt AS (
  UPDATE leads
  SET lead_status = 'opted_out', updated_at = now()
  FROM customer_upsert
  WHERE leads.tenant_id = $1::uuid
    AND leads.customer_id = customer_upsert.id
    AND (SELECT event_type FROM evt) = 'opt_out'
    AND leads.lead_status NOT IN ('converted', 'archived')
  RETURNING leads.id
), seq_opt AS (
  UPDATE followup_sequences
  SET sequence_status = 'cancelled', pause_reason = 'opt_out', updated_at = now()
  FROM customer_upsert
  WHERE followup_sequences.tenant_id = $1::uuid
    AND (SELECT event_type FROM evt) = 'opt_out'
    AND followup_sequences.lead_id IN (
      SELECT id FROM leads WHERE tenant_id = $1::uuid AND customer_id = customer_upsert.id
    )
  RETURNING followup_sequences.id
), lead_insert AS (
  INSERT INTO leads (tenant_id, customer_id, source, lead_status, intent_category, qualification_status)
  SELECT
    $1::uuid,
    customer_upsert.id,
    CASE WHEN COALESCE(p.v->'message'->>'channel', 'sms') = 'whatsapp' THEN 'whatsapp' ELSE 'sms' END,
    'new',
    'PENDING',
    'pending'
  FROM customer_upsert
  CROSS JOIN p
  WHERE (SELECT processing_status FROM evt) IS DISTINCT FROM 'duplicate'
    AND (SELECT event_type FROM evt) IS DISTINCT FROM 'opt_out'
    AND (SELECT event_type FROM evt) IS DISTINCT FROM 'delivery_status'
    AND NOT EXISTS (
      SELECT 1 FROM leads l
      WHERE l.tenant_id = $1::uuid
        AND l.customer_id = customer_upsert.id
        AND l.lead_status NOT IN ('converted', 'lost', 'archived')
    )
  RETURNING id, customer_id
), lead_resolved AS (
  SELECT id, customer_id FROM lead_insert
  UNION ALL
  SELECT l.id, l.customer_id
  FROM leads l
  JOIN customer_upsert cu ON cu.id = l.customer_id
  WHERE l.tenant_id = $1::uuid
    AND l.lead_status NOT IN ('converted', 'lost', 'archived')
    AND NOT EXISTS (SELECT 1 FROM lead_insert)
  ORDER BY 1
  LIMIT 1
), conv_existing AS (
  SELECT co.id, co.customer_id, co.lead_id, co.human_takeover, co.channel
  FROM conversations co
  JOIN customer_upsert cu ON cu.id = co.customer_id
  JOIN p ON true
  WHERE co.tenant_id = $1::uuid
    AND co.channel = COALESCE(p.v->'message'->>'channel', 'whatsapp')
    AND co.closed_at IS NULL
  ORDER BY co.updated_at DESC NULLS LAST
  LIMIT 1
), conv_insert AS (
  INSERT INTO conversations (
    tenant_id, customer_id, lead_id, channel, conversation_status, last_message_at, external_conversation_id
  )
  SELECT
    $1::uuid,
    cu.id,
    lr.id,
    COALESCE(p.v->'message'->>'channel', 'whatsapp'),
    'ai_active',
    now(),
    NULLIF(p.v->'message'->>'conversation_id', '')
  FROM customer_upsert cu
  JOIN lead_resolved lr ON lr.customer_id = cu.id
  CROSS JOIN p
  WHERE NOT EXISTS (SELECT 1 FROM conv_existing)
    AND (SELECT event_type FROM evt) IS DISTINCT FROM 'delivery_status'
  RETURNING id, customer_id, lead_id, human_takeover, channel
), conv AS (
  SELECT id, customer_id, lead_id, human_takeover, channel FROM conv_insert
  UNION ALL
  SELECT id, customer_id, lead_id, human_takeover, channel FROM conv_existing
), msg AS (
  INSERT INTO messages (
    tenant_id, conversation_id, direction, channel, message_content, external_message_id, delivery_status
  )
  SELECT
    $1::uuid,
    conv.id,
    'inbound',
    conv.channel,
    p.v->'message'->>'body',
    NULLIF(p.v->'message'->>'external_message_id', ''),
    CASE WHEN (SELECT event_type FROM evt) = 'opt_out' THEN 'opted_out' ELSE 'received' END
  FROM conv
  CROSS JOIN p
  WHERE (SELECT processing_status FROM evt) IS DISTINCT FROM 'duplicate'
    AND (SELECT event_type FROM evt) IS DISTINCT FROM 'delivery_status'
  ON CONFLICT (tenant_id, channel, external_message_id) WHERE external_message_id IS NOT NULL
  DO NOTHING
  RETURNING id, conversation_id
), conv_touch AS (
  UPDATE conversations
  SET
    last_message_at = now(),
    unread_count = conversations.unread_count + 1,
    updated_at = now(),
    lead_id = COALESCE(conversations.lead_id, conv.lead_id)
  FROM conv
  WHERE conversations.id = conv.id
    AND EXISTS (SELECT 1 FROM msg)
  RETURNING conversations.id
), evt_done AS (
  UPDATE webhook_events
  SET processing_status = 'processed', processed_at = now()
  FROM evt
  WHERE webhook_events.id = evt.id
    AND evt.processing_status = 'processing'
  RETURNING webhook_events.id
)
SELECT
  $1::uuid AS tenant_id,
  conv.id AS conversation_id,
  COALESCE(conv.lead_id, lead_resolved.id) AS lead_id,
  COALESCE(conv.customer_id, customer_upsert.id) AS customer_id,
  evt.event_type,
  evt.external_event_id AS event_id,
  evt.provider,
  COALESCE(p.v->'message'->>'channel', conv.channel) AS channel,
  p.v->'message'->>'body' AS message_content,
  p.v->'message'->>'from' AS customer_phone,
  COALESCE(conv.human_takeover, false) AS human_takeover,
  (evt.processing_status IS DISTINCT FROM 'duplicate'
    AND evt.event_type = 'inbound_message'
    AND msg.id IS NOT NULL) AS is_new_message,
  evt.processing_status,
  msg.id AS message_id,
  (SELECT id FROM delivery_upd LIMIT 1) AS delivery_message_id
FROM evt
CROSS JOIN p
LEFT JOIN customer_upsert ON true
LEFT JOIN lead_resolved ON true
LEFT JOIN conv ON true
LEFT JOIN msg ON true
LEFT JOIN consent_ins ON true
LEFT JOIN lead_opt ON true
LEFT JOIN seq_opt ON true
LEFT JOIN conv_touch ON true
LEFT JOIN evt_done ON true
LIMIT 1;
