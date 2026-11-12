const base = $('Parse AI response').first().json;
const response = $input.first().json || {};
const providerId = response.sid || response.messages?.[0]?.id || null;
const statusCode = Number(response.status || response.statusCode || response.httpStatus || 0);
const failed = !providerId && (
  Boolean(response.error)
  || Boolean(response.error_message)
  || statusCode >= 400
  || (response.code != null && Number(response.code) >= 20000)
  || Boolean(response.message && !providerId && (response.status >= 400 || response.code))
);
const deliveryStatus = providerId ? 'sent' : 'failed';
return [{ json: {
  ...base,
  provider_message_id: providerId || ('evt-out:' + String(base.event_id || '')),
  delivery_status: deliveryStatus,
  send_failed: Boolean(failed || !providerId),
} }];
