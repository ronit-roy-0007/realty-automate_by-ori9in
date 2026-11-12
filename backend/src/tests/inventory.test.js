'use strict';

const assert = require('node:assert/strict');
const { formatRecommendationReply } = require('../services/inventory');
const { weekdaySlots } = require('../services/calendar');

const empty = formatRecommendationReply([]);
assert.match(empty, /do not have a verified match/);

const text = formatRecommendationReply([
  { property_name: 'Oak Street', availability_status: 'available', city: 'Dallas', state: 'TX', price: 410000, bedrooms: 3, bathrooms: 2 },
]);
assert.match(text, /Oak Street/);
assert.match(text, /Dallas/);

const slots = weekdaySlots({
  start: '2026-11-09T00:00:00.000Z',
  end: '2026-11-14T00:00:00.000Z',
  timezone: 'America/Chicago',
});
assert.ok(slots.length >= 1);
assert.ok(slots.every((slot) => slot.start < slot.end));

const busy = weekdaySlots({
  start: '2026-11-09T00:00:00.000Z',
  end: '2026-11-14T00:00:00.000Z',
  timezone: 'America/Chicago',
  busyRanges: [{ start: slots[0].start, end: slots[0].end }],
});
assert.ok(!busy.some((slot) => slot.start === slots[0].start));

console.log('Inventory and calendar unit tests passed');
