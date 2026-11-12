'use strict';

const assert = require('node:assert/strict');
const {
  normalizeMessagingEvents,
  expandMetaEnvelope,
  detectHumanRequest,
  parseConversationModelText,
  outboundDeliveryFromProviderResponse,
} = require('../services/metaWebhook');

const native = {
  object: 'whatsapp_business_account',
  entry: [{
    id: 'WABA',
    changes: [{
      field: 'messages',
      value: {
        messaging_product: 'whatsapp',
        metadata: { display_phone_number: '12145550100', phone_number_id: 'PHONE123' },
        contacts: [{ profile: { name: 'Alex' }, wa_id: '15125550113' }],
        messages: [
          { from: '15125550113', id: 'wamid.A', timestamp: '1730000000', type: 'text', text: { body: 'Looking to buy in Austin' } },
          { from: '15125550113', id: 'wamid.B', timestamp: '1730000001', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: '1', title: 'Yes' } } },
        ],
        statuses: [
          { id: 'wamid.OUT1', status: 'delivered', timestamp: '1730000002', recipient_id: '15125550113' },
          { id: 'wamid.OUT1', status: 'read', timestamp: '1730000003', recipient_id: '15125550113' },
        ],
      },
    }],
  }],
};

const expanded = expandMetaEnvelope(native);
assert.equal(expanded.length, 4);
assert.equal(expanded[0].event_type, 'inbound_message');
assert.equal(expanded[0].provider_account_id, 'PHONE123');
assert.equal(expanded[0].message.body, 'Looking to buy in Austin');
assert.equal(expanded[1].message.body, 'Yes');
assert.equal(expanded[2].event_type, 'delivery_status');
assert.equal(expanded[2].creates_customer, false);
assert.equal(expanded[2].delivery_status, 'delivered');
assert.equal(expanded[3].delivery_status, 'read');
assert.equal(expanded[2].event_id, 'status:wamid.OUT1:delivered');
assert.equal(expanded[3].event_id, 'status:wamid.OUT1:read');

const multiEntry = normalizeMessagingEvents({
  object: 'whatsapp_business_account',
  entry: [
    { changes: [{ value: { metadata: { phone_number_id: 'P1' }, messages: [{ from: '1', id: 'm1', type: 'text', text: { body: 'Hi' } }] } }] },
    { changes: [{ value: { metadata: { phone_number_id: 'P1' }, statuses: [{ id: 'out', status: 'failed' }] } }] },
  ],
});
assert.equal(multiEntry.length, 2);
assert.equal(multiEntry[0].event_type, 'inbound_message');
assert.equal(multiEntry[1].event_type, 'delivery_status');
assert.equal(multiEntry[1].creates_customer, false);

const twilio = normalizeMessagingEvents({
  provider: 'twilio',
  event_id: 'SM123',
  MessageSid: 'SM123',
  message: { from: 'whatsapp:+15125550113', to: 'whatsapp:+12145550100', channel: 'whatsapp', body: 'Hello' },
});
assert.equal(twilio.length, 1);
assert.equal(twilio[0].provider, 'twilio');
assert.equal(twilio[0].event_type, 'inbound_message');
assert.equal(twilio[0].message.from, '+15125550113');

const malformed = normalizeMessagingEvents({ object: 'whatsapp_business_account', entry: [] });
assert.equal(malformed[0].event_type, 'unsupported');

assert.equal(detectHumanRequest('Can I speak to an agent?'), true);
assert.equal(detectHumanRequest('Looking to buy a condo'), false);

assert.equal(parseConversationModelText('```json\n{"reply":"ok","escalate":false}\n```').reply, 'ok');
assert.equal(parseConversationModelText('not json'), null);
assert.equal(parseConversationModelText(''), null);

const sent = outboundDeliveryFromProviderResponse({ sid: 'SM1' });
assert.equal(sent.delivery_status, 'sent');
assert.equal(sent.send_failed, false);
const failed = outboundDeliveryFromProviderResponse({ status: 500, error: { message: 'boom' } });
assert.equal(failed.delivery_status, 'failed');
assert.equal(failed.send_failed, true);
assert.equal(failed.provider_message_id, null);

console.log('Meta webhook and conversation helper tests passed');
