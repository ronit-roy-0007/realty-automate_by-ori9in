'use strict';

const { mapMetaDeliveryStatus } = require('./messaging');

const OPT_OUT_RE = /^(stop|stopall|unsubscribe|cancel|end|quit|arret|alto)$/i;

function normalizePhone(value) {
  const normalized = String(value || '').replace(/^whatsapp:/i, '').replace(/[^0-9+]/g, '').replace(/^00/, '+');
  return normalized && /[0-9]/.test(normalized) ? normalized : null;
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
  const text = message.text?.body || message.body || message.Body || message.text || interactiveText(message) || '';
  return String(text || '');
}

function isMetaEnvelope(body) {
  if (!body || typeof body !== 'object') return false;
  return body.object === 'whatsapp_business_account'
    || Boolean(body.entry?.[0]?.changes)
    || body.provider === 'meta';
}

function mapStatus(status) {
  return mapMetaDeliveryStatus(status);
}

function eventFromMetaMessage({ value, message, contact, field }) {
  const metadata = value?.metadata || {};
  const phoneNumberId = metadata.phone_number_id || null;
  const displayPhone = metadata.display_phone_number || null;
  const text = inboundText(message);
  const optOut = OPT_OUT_RE.test(text.trim());
  const from = normalizePhone(message?.from);
  const to = normalizePhone(displayPhone);
  const type = String(message?.type || (text ? 'text' : 'unknown'));
  const supported = type === 'text' || type === 'interactive' || type === 'button' || Boolean(text);
  const eventId = message?.id || null;
  return {
    provider: 'meta',
    event_id: eventId,
    event_type: optOut ? 'opt_out' : (supported ? 'inbound_message' : 'unsupported'),
    provider_account_id: phoneNumberId,
    contact_name: contact?.profile?.name || null,
    message: {
      external_message_id: eventId,
      conversation_id: null,
      from,
      to,
      channel: 'whatsapp',
      body: text,
      delivery_status: 'received',
      opt_in: null,
      message_type: type,
    },
    received_at: message?.timestamp ? new Date(Number(message.timestamp) * 1000).toISOString() : new Date().toISOString(),
    meta_field: field || 'messages',
    creates_customer: Boolean(from) && (optOut || supported),
  };
}

function eventFromMetaStatus({ value, status, field }) {
  const metadata = value?.metadata || {};
  const phoneNumberId = metadata.phone_number_id || null;
  const mapped = mapStatus(status?.status);
  const statusId = status?.id || null;
  return {
    provider: 'meta',
    event_id: statusId ? `status:${statusId}:${mapped}` : null,
    event_type: 'delivery_status',
    provider_account_id: phoneNumberId,
    contact_name: null,
    message: {
      external_message_id: statusId,
      conversation_id: null,
      from: null,
      to: normalizePhone(status?.recipient_id),
      channel: 'whatsapp',
      body: '',
      delivery_status: mapped,
      opt_in: null,
      message_type: 'status',
    },
    received_at: status?.timestamp ? new Date(Number(status.timestamp) * 1000).toISOString() : new Date().toISOString(),
    meta_field: field || 'messages',
    creates_customer: false,
    provider_message_id: statusId,
    delivery_status: mapped,
    status_errors: Array.isArray(status?.errors) ? status.errors : [],
  };
}

function expandMetaEnvelope(body) {
  const events = [];
  const entries = Array.isArray(body?.entry) ? body.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value || {};
      const field = change?.field;
      if (field && field !== 'messages') {
        events.push({
          provider: 'meta',
          event_id: entry?.id ? `unsupported:${entry.id}:${field}` : null,
          event_type: 'unsupported',
          provider_account_id: value?.metadata?.phone_number_id || null,
          message: {
            external_message_id: null,
            from: null,
            to: null,
            channel: 'whatsapp',
            body: '',
            delivery_status: null,
          },
          creates_customer: false,
          received_at: new Date().toISOString(),
        });
        continue;
      }
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      const messages = Array.isArray(value.messages) ? value.messages : [];
      const statuses = Array.isArray(value.statuses) ? value.statuses : [];
      for (const message of messages) {
        const contact = contacts.find((item) => item?.wa_id && String(item.wa_id) === String(message.from)) || contacts[0] || null;
        events.push(eventFromMetaMessage({ value, message, contact, field }));
      }
      for (const status of statuses) {
        events.push(eventFromMetaStatus({ value, status, field }));
      }
      if (!messages.length && !statuses.length) {
        events.push({
          provider: 'meta',
          event_id: entry?.id ? `empty:${entry.id}` : null,
          event_type: 'unsupported',
          provider_account_id: value?.metadata?.phone_number_id || null,
          message: { external_message_id: null, from: null, to: null, channel: 'whatsapp', body: '', delivery_status: null },
          creates_customer: false,
          received_at: new Date().toISOString(),
        });
      }
    }
  }
  return events;
}

function normalizeTwilioLike(body) {
  const m = body.message || body.messages?.[0] || body;
  const rawFrom = m.from || m.From || body.From || '';
  const rawTo = m.to || m.To || body.To || '';
  const text = String(m.text?.body || m.body || m.Body || m.text || interactiveText(m) || '');
  const optOut = OPT_OUT_RE.test(text.trim());
  const isWa = String(m.channel || body.channel || '').toLowerCase() === 'whatsapp'
    || String(rawFrom).startsWith('whatsapp:')
    || String(rawTo).startsWith('whatsapp:');
  const eventId = body.event_id || body.MessageSid || m.id || m.external_message_id || null;
  const provider = String(body.provider || 'twilio').toLowerCase() === 'whatsapp' ? 'twilio' : String(body.provider || 'twilio').toLowerCase();
  return [{
    provider: provider === 'meta' ? 'meta' : provider,
    event_id: eventId,
    event_type: optOut ? 'opt_out' : (body.event_type === 'delivery_status' ? 'delivery_status' : 'inbound_message'),
    provider_account_id: body.provider_account_id || body.phone_number_id || rawTo,
    contact_name: m.profileName || body.ProfileName || null,
    message: {
      external_message_id: m.external_message_id || body.MessageSid || m.id || eventId,
      conversation_id: m.conversation_id || body.conversation_id || null,
      from: normalizePhone(rawFrom),
      to: normalizePhone(rawTo),
      channel: isWa ? 'whatsapp' : (m.channel || body.channel || 'sms'),
      body: text,
      delivery_status: body.event_type === 'delivery_status' ? (m.delivery_status || 'unknown') : 'received',
      opt_in: m.opt_in ?? body.opt_in ?? null,
    },
    received_at: body.received_at || new Date().toISOString(),
    creates_customer: body.event_type !== 'delivery_status',
  }];
}

function normalizeMessagingEvents(incoming) {
  if (!incoming || typeof incoming !== 'object') return [];
  const body = incoming.body && typeof incoming.body === 'object' && (incoming.body.entry || incoming.body.From || incoming.body.message)
    ? incoming.body
    : incoming;
  if (isMetaEnvelope(body) && Array.isArray(body.entry)) {
    const expanded = expandMetaEnvelope(body).filter((event) => event.event_id || event.event_type === 'unsupported');
    return expanded.length ? expanded : [{
      provider: 'meta',
      event_id: null,
      event_type: 'unsupported',
      provider_account_id: null,
      message: { external_message_id: null, from: null, to: null, channel: 'whatsapp', body: '', delivery_status: null },
      creates_customer: false,
      received_at: new Date().toISOString(),
    }];
  }
  return normalizeTwilioLike(body);
}

function detectHumanRequest(text) {
  const raw = String(text || '').toLowerCase();
  return /\b(human|agent|person|representative|speak to someone|talk to (a |an )?person|manager|real person|live agent)\b/.test(raw);
}

function parseConversationModelText(raw) {
  let text = String(raw || '').trim();
  if (!text) return null;
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
    }
    return null;
  }
}

function outboundDeliveryFromProviderResponse(response) {
  const payload = response && typeof response === 'object' ? response : {};
  const providerId = payload.sid || payload.messages?.[0]?.id || null;
  const statusCode = Number(payload.status || payload.statusCode || payload.httpStatus || 0);
  const failed = !providerId && (
    Boolean(payload.error)
    || Boolean(payload.error_message)
    || statusCode >= 400
    || (payload.code != null && Number(payload.code) >= 20000)
  );
  return {
    provider_message_id: providerId || null,
    delivery_status: providerId ? 'sent' : (failed ? 'failed' : 'queued'),
    send_failed: Boolean(failed || !providerId),
  };
}

module.exports = {
  normalizePhone,
  interactiveText,
  inboundText,
  isMetaEnvelope,
  expandMetaEnvelope,
  normalizeMessagingEvents,
  eventFromMetaMessage,
  eventFromMetaStatus,
  detectHumanRequest,
  parseConversationModelText,
  outboundDeliveryFromProviderResponse,
  OPT_OUT_RE,
};
