'use strict';

const { fetchWithTimeout } = require('../http');

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

function toIso(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function overlaps(slot, block) {
  if (!slot?.start || !slot?.end || !block?.start || !block?.end) return false;
  return slot.start < block.end && slot.end > block.start;
}

function subtractBusy(slots, busyRanges = []) {
  const busy = (busyRanges || []).map((block) => ({
    start: toIso(block.start) || block.start,
    end: toIso(block.end) || block.end,
  }));
  return (slots || []).filter((slot) => !busy.some((block) => overlaps(slot, block)));
}

function weekdaySlots({ start, end, timezone, durationMinutes = 60, busyRanges = [] }) {
  const slots = [];
  const cursor = new Date(start);
  cursor.setUTCHours(15, 0, 0, 0);
  const limit = new Date(end);
  while (cursor < limit && slots.length < 12) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      const slotEnd = new Date(cursor.getTime() + durationMinutes * 60 * 1000);
      slots.push({
        start: cursor.toISOString(),
        end: slotEnd.toISOString(),
        timezone: timezone || 'America/Chicago',
        source: demoModeEnabled() ? 'demo' : 'local',
      });
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return subtractBusy(slots, busyRanges);
}

async function googleAccessToken({ client_id, client_secret, refresh_token }) {
  if (!client_id || !client_secret || !refresh_token) return null;
  const body = new URLSearchParams({
    client_id,
    client_secret,
    refresh_token,
    grant_type: 'refresh_token',
  });
  const response = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  }, 12000);
  if (!response.ok) return null;
  const json = await response.json();
  return json.access_token || null;
}

async function listAvailability({ credentials = {}, start, end, timezone, durationMinutes = 60, busyRanges = [] }) {
  const windowStart = toIso(start) || new Date().toISOString();
  const windowEnd = toIso(end) || new Date(Date.now() + 7 * 86400000).toISOString();
  if (demoModeEnabled() || !credentials.refresh_token) {
    return {
      provider: credentials.refresh_token ? 'google_calendar' : 'local',
      slots: weekdaySlots({ start: windowStart, end: windowEnd, timezone, durationMinutes, busyRanges }),
      busy: busyRanges,
      simulated: demoModeEnabled(),
    };
  }
  const token = await googleAccessToken(credentials);
  if (!token) {
    return {
      provider: 'local',
      slots: weekdaySlots({ start: windowStart, end: windowEnd, timezone, durationMinutes }),
      busy: [],
      warning: 'Google Calendar token refresh failed; showing locally generated office hours.',
    };
  }
  const calendarId = credentials.calendar_id || 'primary';
  const response = await fetchWithTimeout('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      timeMin: windowStart,
      timeMax: windowEnd,
      timeZone: timezone || 'America/Chicago',
      items: [{ id: calendarId }],
    }),
  }, 12000);
  if (!response.ok) {
    return {
      provider: 'google_calendar',
      slots: weekdaySlots({ start: windowStart, end: windowEnd, timezone, durationMinutes }),
      busy: [],
      warning: 'Google Calendar free/busy lookup failed; showing locally generated office hours.',
    };
  }
  const json = await response.json();
  const busy = json.calendars?.[calendarId]?.busy || [];
  const combinedBusy = [...busy, ...(busyRanges || [])];
  const candidates = weekdaySlots({ start: windowStart, end: windowEnd, timezone, durationMinutes, busyRanges: combinedBusy });
  return { provider: 'google_calendar', slots: candidates, busy: combinedBusy, simulated: false };
}

async function createCalendarEvent({ credentials = {}, summary, description, start, end, timezone, attendees = [] }) {
  if ((demoModeEnabled() && String(process.env.LIVE_DELIVERY || '').toLowerCase() !== 'true') || !credentials.refresh_token) {
    return {
      id: `local_${Date.now()}`,
      provider: credentials.refresh_token ? 'google_calendar' : 'local',
      htmlLink: null,
      simulated: true,
    };
  }
  const token = await googleAccessToken(credentials);
  if (!token) {
    const err = new Error('Google Calendar token refresh failed');
    err.code = 'CALENDAR_AUTH';
    throw err;
  }
  const calendarId = encodeURIComponent(credentials.calendar_id || 'primary');
  const response = await fetchWithTimeout(`https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    timeout: 12000,
    body: JSON.stringify({
      summary: summary || 'Aether Realty appointment',
      description: description || '',
      start: { dateTime: start, timeZone: timezone || 'America/Chicago' },
      end: { dateTime: end, timeZone: timezone || 'America/Chicago' },
      attendees: attendees.filter(Boolean).map((email) => ({ email })),
    }),
  });
  const json = await response.json();
  if (!response.ok) {
    const err = new Error(json.error?.message || `Google Calendar HTTP ${response.status}`);
    err.code = 'CALENDAR_HTTP';
    throw err;
  }
  return { id: json.id, provider: 'google_calendar', htmlLink: json.htmlLink || null, simulated: false };
}

module.exports = { listAvailability, weekdaySlots, googleAccessToken, createCalendarEvent, subtractBusy };
