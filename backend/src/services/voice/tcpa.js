'use strict';

const ALLOWED_PURPOSES = Object.freeze([
  'requested_callback',
  'qualified_follow_up',
  'appointment_reminder',
  'appointment_confirmation',
  'missed_call_callback',
]);

const CALL_WINDOW_START = 8;
const CALL_WINDOW_END = 20; // 8:00 PM strictly complies with FL, OK, MD state mini-TCPAs
const DEFAULT_MAX_ATTEMPTS = 3;

const AREA_CODE_TIMEZONES = Object.freeze({
  // Pacific (PT)
  '206': 'America/Los_Angeles', '209': 'America/Los_Angeles', '213': 'America/Los_Angeles',
  '253': 'America/Los_Angeles', '310': 'America/Los_Angeles', '323': 'America/Los_Angeles',
  '360': 'America/Los_Angeles', '408': 'America/Los_Angeles', '415': 'America/Los_Angeles',
  '425': 'America/Los_Angeles', '442': 'America/Los_Angeles', '503': 'America/Los_Angeles',
  '509': 'America/Los_Angeles', '510': 'America/Los_Angeles', '530': 'America/Los_Angeles',
  '541': 'America/Los_Angeles', '559': 'America/Los_Angeles', '562': 'America/Los_Angeles',
  '619': 'America/Los_Angeles', '626': 'America/Los_Angeles', '650': 'America/Los_Angeles',
  '657': 'America/Los_Angeles', '661': 'America/Los_Angeles', '707': 'America/Los_Angeles',
  '714': 'America/Los_Angeles', '747': 'America/Los_Angeles', '760': 'America/Los_Angeles',
  '805': 'America/Los_Angeles', '818': 'America/Los_Angeles', '831': 'America/Los_Angeles',
  '858': 'America/Los_Angeles', '909': 'America/Los_Angeles', '916': 'America/Los_Angeles',
  '925': 'America/Los_Angeles', '949': 'America/Los_Angeles', '951': 'America/Los_Angeles',
  '971': 'America/Los_Angeles',
  // Mountain (MT)
  '303': 'America/Denver', '385': 'America/Denver', '406': 'America/Denver',
  '435': 'America/Denver', '505': 'America/Denver', '575': 'America/Denver',
  '602': 'America/Denver', '623': 'America/Denver', '719': 'America/Denver',
  '720': 'America/Denver', '801': 'America/Denver', '928': 'America/Denver',
  '970': 'America/Denver',
  // Central (CT)
  '210': 'America/Chicago', '214': 'America/Chicago', '217': 'America/Chicago',
  '281': 'America/Chicago', '312': 'America/Chicago', '314': 'America/Chicago',
  '319': 'America/Chicago', '334': 'America/Chicago', '346': 'America/Chicago',
  '414': 'America/Chicago', '469': 'America/Chicago', '504': 'America/Chicago',
  '512': 'America/Chicago', '515': 'America/Chicago', '612': 'America/Chicago',
  '615': 'America/Chicago', '630': 'America/Chicago', '708': 'America/Chicago',
  '713': 'America/Chicago', '715': 'America/Chicago', '815': 'America/Chicago',
  '816': 'America/Chicago', '817': 'America/Chicago', '832': 'America/Chicago',
  '901': 'America/Chicago', '903': 'America/Chicago', '918': 'America/Chicago',
  '940': 'America/Chicago', '956': 'America/Chicago', '972': 'America/Chicago',
  // Eastern (ET)
  '201': 'America/New_York', '202': 'America/New_York', '203': 'America/New_York',
  '212': 'America/New_York', '215': 'America/New_York', '216': 'America/New_York',
  '239': 'America/New_York', '267': 'America/New_York', '305': 'America/New_York',
  '315': 'America/New_York', '321': 'America/New_York', '352': 'America/New_York',
  '404': 'America/New_York', '407': 'America/New_York', '412': 'America/New_York',
  '484': 'America/New_York', '516': 'America/New_York', '518': 'America/New_York',
  '561': 'America/New_York', '585': 'America/New_York', '609': 'America/New_York',
  '610': 'America/New_York', '617': 'America/New_York', '703': 'America/New_York',
  '704': 'America/New_York', '716': 'America/New_York', '717': 'America/New_York',
  '718': 'America/New_York', '727': 'America/New_York', '754': 'America/New_York',
  '770': 'America/New_York', '772': 'America/New_York', '804': 'America/New_York',
  '813': 'America/New_York', '845': 'America/New_York', '856': 'America/New_York',
  '860': 'America/New_York', '862': 'America/New_York', '904': 'America/New_York',
  '908': 'America/New_York', '914': 'America/New_York', '917': 'America/New_York',
  '919': 'America/New_York', '954': 'America/New_York', '973': 'America/New_York',
  // Alaska & Hawaii
  '907': 'America/Anchorage', '808': 'Pacific/Honolulu',
});

function timezoneFromPhone(phone) {
  if (!phone) return null;
  const digits = String(phone).replace(/\D/g, '');
  const tenDigits = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (tenDigits.length >= 3) {
    const area = tenDigits.slice(0, 3);
    return AREA_CODE_TIMEZONES[area] || null;
  }
  return null;
}

function hourInTimezone(date, timezone) {
  try {
    const hour = Number(new Intl.DateTimeFormat('en-US', {
      hour: 'numeric', hour12: false, timeZone: timezone || 'America/Chicago',
    }).format(date));
    return Number.isFinite(hour) ? hour : date.getHours();
  } catch {
    return date.getHours();
  }
}

function withinCallingHours(date, timezone) {
  const hour = hourInTimezone(date instanceof Date ? date : new Date(), timezone);
  return hour >= CALL_WINDOW_START && hour < CALL_WINDOW_END;
}

function nextCallingWindow(date, timezone) {
  const now = date instanceof Date ? date : new Date();
  if (withinCallingHours(now, timezone)) return now;
  const hour = hourInTimezone(now, timezone);
  const hoursUntil = hour >= CALL_WINDOW_END ? (24 - hour + CALL_WINDOW_START) : (CALL_WINDOW_START - hour);
  return new Date(now.getTime() + Math.max(1, hoursUntil) * 3600 * 1000);
}

function inboundInquiryConsent(consent) {
  return Boolean(consent?.inbound_inquiry || consent?.inbound_call_at);
}

function hasMarketingConsent(customer) {
  const consent = customer?.consent_state || {};
  if (consent.opted_out_at || consent.dnc === true || consent.marketing === false) return false;
  return consent.marketing === true;
}

function hasVoiceConsent(customer, purpose) {
  const consent = customer?.consent_state || {};
  if (consent.opted_out_at || consent.voice === false || consent.dnc === true) return false;
  if (purpose === 'requested_callback') {
    return Boolean(consent.callback_requested_at || consent.voice === true);
  }
  if (purpose === 'appointment_reminder' || purpose === 'appointment_confirmation') {
    return Boolean(consent.appointment === true || consent.voice === true || consent.callback_requested_at);
  }
  if (purpose === 'missed_call_callback') {
    return Boolean(consent.inbound_call_at || consent.voice === true);
  }
  if (purpose === 'qualified_follow_up') {
    return consent.voice === true;
  }
  return consent.voice === true;
}

function purposeAllowed(purpose) {
  return ALLOWED_PURPOSES.includes(String(purpose || ''));
}

function inboundDoesNotGrantMarketing(consent) {
  return !hasMarketingConsent({ consent_state: consent });
}

function assertCanPlaceOutbound({ customer, purpose, timezone, now = new Date(), attemptCount = 0, maxAttempts = DEFAULT_MAX_ATTEMPTS, onDnc = false }) {
  if (!purposeAllowed(purpose)) {
    const err = new Error('Outbound purpose is not allowed under TCPA policy');
    err.code = 'TCPA_PURPOSE';
    throw err;
  }
  if (onDnc || customer?.consent_state?.dnc === true) {
    const err = new Error('Number is on the do-not-call list');
    err.code = 'TCPA_DNC';
    throw err;
  }
  if (!hasVoiceConsent(customer, purpose)) {
    const err = new Error('No recorded consent for this outbound call');
    err.code = 'TCPA_CONSENT';
    throw err;
  }
  if (Number(attemptCount) >= Number(maxAttempts || DEFAULT_MAX_ATTEMPTS)) {
    const err = new Error('Outbound retry limit reached');
    err.code = 'TCPA_RETRY_LIMIT';
    throw err;
  }
  const resolvedTz = timezone || customer?.timezone || timezoneFromPhone(customer?.phone) || 'America/Chicago';
  if (!withinCallingHours(now, resolvedTz)) {
    const err = new Error('Outside allowed calling hours (08:00-20:00 called-party local time)');
    err.code = 'TCPA_HOURS';
    err.retryAt = nextCallingWindow(now, resolvedTz);
    throw err;
  }
  return true;
}

function recordingDisclosure(agencyName) {
  const name = agencyName || 'our agency';
  return `This call may be recorded for quality and coaching. I am an automated AI assistant with ${name}.`;
}

module.exports = {
  ALLOWED_PURPOSES,
  CALL_WINDOW_START,
  CALL_WINDOW_END,
  DEFAULT_MAX_ATTEMPTS,
  AREA_CODE_TIMEZONES,
  timezoneFromPhone,
  withinCallingHours,
  nextCallingWindow,
  hasVoiceConsent,
  hasMarketingConsent,
  inboundInquiryConsent,
  inboundDoesNotGrantMarketing,
  purposeAllowed,
  assertCanPlaceOutbound,
  recordingDisclosure,
};
