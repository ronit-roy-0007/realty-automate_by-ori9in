WITH tenant_context AS MATERIALIZED (
  SELECT set_config('app.tenant_id', $1, true) AS configured_tenant
)
INSERT INTO messages (tenant_id, conversation_id, direction, channel, message_content, external_message_id, delivery_status)
SELECT $1::uuid, $2::uuid, 'outbound', $3, $4, NULLIF($5, ''), COALESCE(NULLIF($6, ''), 'failed')
FROM tenant_context
WHERE $4 IS NOT NULL AND length(trim($4)) > 0
ON CONFLICT (tenant_id, channel, external_message_id) WHERE external_message_id IS NOT NULL
DO NOTHING;
UPDATE conversations SET last_message_at = now(), updated_at = now() WHERE tenant_id = $1::uuid AND id = $2::uuid;
SELECT $1::uuid AS tenant_id, $2::uuid AS conversation_id, $7::text AS event_id, $8::text AS event_type, $4::text AS reply, $6::text AS delivery_status;
