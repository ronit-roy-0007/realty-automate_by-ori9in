const incoming = $input.first().json;
const body = incoming.body && typeof incoming.body === 'object' && (incoming.body.entry || incoming.body.From || incoming.body.message)
  ? incoming.body
  : incoming;

function phone(v) {
  const normalized = String(v || '').replace(/^whatsapp:/i, '').replace(/[^0-9+]/g, '').replace(/^00/, '+');
  return normalized && /[0-9]/.test(normalized) ? normalized : '';
}

function interactiveText(message) {
  if (!message || typeof message !== 'object') return '';
  return String(
    message.interactive?.button_reply?.title
    || message.interactive?.list_reply?.title
    || message.interactive?.button_reply?.id
    || message.interactive?.list_reply?.id
    || message.button?.text
    || message.button?.payload
    || '',
  );
}

function inboundText(message) {
  if (!message || typeof message !== 'object') return '';
  return String(message.text?.body || message.body || message.Body || message.text || interactiveText(message) || '');
}

const OPT_OUT = /^(stop|stopall|unsubscribe|cancel|end|quit|arret|alto)$/i;

function mapMetaStatus(status) {
  const raw = String(status || '').toLowerCase();
  if (raw === 'read') return 'read';
  if (raw === 'delivered') return 'delivered';
  if (raw === 'sent') return 'sent';
  if (raw === 'failed' || raw === 'undelivered') return 'failed';
  if (raw === 'deleted') return 'undeliverable';
  return 'queued';
}

function expandMeta(envelope) {
  const events = [];
  const entries = Array.isArray(envelope.entry) ? envelope.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value || {};
      const field = change?.field;
      const phoneNumberId = value?.metadata?.phone_number_id || null;
      const displayPhone = value?.metadata?.display_phone_number || '';
      if (field && field !== 'messages') {
        events.push({
          json: {
            provider: 'meta',
            event_id: entry?.id ? `unsupported:${entry.id}:${field}` : null,
            event_type: 'unsupported',
            provider_account_id: phoneNumberId,
            contact_name: null,
            message: { external_message_id: null, conversation_id: null, from: '', to: phone(displayPhone), channel: 'whatsapp', body: '', delivery_status: null, opt_in: null },
            received_at: new Date().toISOString(),
          },
        });
        continue;
      }
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      const messages = Array.isArray(value.messages) ? value.messages : [];
      const statuses = Array.isArray(value.statuses) ? value.statuses : [];
      for (const message of messages) {
        const text = inboundText(message);
        const optOut = OPT_OUT.test(text.trim());
        const type = String(message.type || (text ? 'text' : 'unknown'));
        const supported = type === 'text' || type === 'interactive' || type === 'button' || Boolean(text);
        const eventId = message.id || null;
        const contact = contacts.find((item) => item?.wa_id && String(item.wa_id) === String(message.from)) || contacts[0] || null;
        events.push({
          json: {
            provider: 'meta',
            event_id: eventId,
            event_type: optOut ? 'opt_out' : (supported ? 'inbound_message' : 'unsupported'),
            provider_account_id: phoneNumberId,
            contact_name: contact?.profile?.name || null,
            message: {
              external_message_id: eventId,
              conversation_id: null,
              from: phone(message.from),
              to: phone(displayPhone),
              channel: 'whatsapp',
              body: text,
              delivery_status: 'received',
              opt_in: null,
            },
            received_at: message.timestamp ? new Date(Number(message.timestamp) * 1000).toISOString() : new Date().toISOString(),
          },
        });
      }
      for (const status of statuses) {
        const mapped = mapMetaStatus(status.status);
        const statusId = status.id || null;
        events.push({
          json: {
            provider: 'meta',
            event_id: statusId ? `status:${statusId}:${mapped}` : null,
            event_type: 'delivery_status',
            provider_account_id: phoneNumberId,
            contact_name: null,
            message: {
              external_message_id: statusId,
              conversation_id: null,
              from: '',
              to: phone(status.recipient_id),
              channel: 'whatsapp',
              body: '',
              delivery_status: mapped,
              opt_in: null,
            },
            received_at: status.timestamp ? new Date(Number(status.timestamp) * 1000).toISOString() : new Date().toISOString(),
          },
        });
      }
      if (!messages.length && !statuses.length) {
        events.push({
          json: {
            provider: 'meta',
            event_id: entry?.id ? `empty:${entry.id}` : null,
            event_type: 'unsupported',
            provider_account_id: phoneNumberId,
            contact_name: null,
            message: { external_message_id: null, conversation_id: null, from: '', to: phone(displayPhone), channel: 'whatsapp', body: '', delivery_status: null, opt_in: null },
            received_at: new Date().toISOString(),
          },
        });
      }
    }
  }
  return events;
}

if (body.object === 'whatsapp_business_account' || Array.isArray(body.entry)) {
  const expanded = expandMeta(body);
  return expanded.length ? expanded : [{
    json: {
      provider: 'meta',
      event_id: null,
      event_type: 'unsupported',
      provider_account_id: null,
      contact_name: null,
      message: { external_message_id: null, conversation_id: null, from: '', to: '', channel: 'whatsapp', body: '', delivery_status: null, opt_in: null },
      received_at: new Date().toISOString(),
    },
  }];
}

const m = body.message || body.messages?.[0] || body;
const rawFrom = String(m.from || m.From || body.From || '');
const rawTo = String(m.to || m.To || body.To || '');
const isMeta = body.provider === 'meta';
const isWa = isMeta || String(m.channel || body.channel || '').toLowerCase() === 'whatsapp' || rawFrom.startsWith('whatsapp:') || rawTo.startsWith('whatsapp:');
const text = inboundText(m);
const optOut = OPT_OUT.test(text.trim());
const provider = isMeta ? 'meta' : String(body.provider || 'twilio').toLowerCase();
const channel = isWa ? 'whatsapp' : (m.channel || body.channel || 'sms');
const eventId = body.event_id || body.MessageSid || m.id || m.external_message_id || null;
let eventType = body.event_type || 'inbound_message';
if (optOut) eventType = 'opt_out';
else if (eventType === 'delivery_status') eventType = 'delivery_status';
return [{
  json: {
    provider: provider === 'whatsapp' ? 'twilio' : provider,
    event_id: eventId,
    event_type: eventType,
    provider_account_id: body.provider_account_id || body.phone_number_id || body.To || body.to || rawTo,
    contact_name: m.profileName || body.ProfileName || null,
    message: {
      external_message_id: m.external_message_id || body.MessageSid || m.id || eventId,
      conversation_id: m.conversation_id || body.conversation_id || null,
      from: phone(rawFrom),
      to: phone(rawTo),
      channel,
      body: text,
      delivery_status: eventType === 'delivery_status' ? (m.delivery_status || 'unknown') : 'received',
      opt_in: m.opt_in ?? body.opt_in ?? null,
    },
    received_at: body.received_at || new Date().toISOString(),
  },
}];
