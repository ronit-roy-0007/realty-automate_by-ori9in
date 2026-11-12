'use strict';

const crypto = require('node:crypto');
const { pool, withTenant } = require('../db');
const { loadVault } = require('./credentials');
const { sendTwilio, sendMeta, getTwilioMessageStatus, mapTwilioMessageStatus } = require('./messaging');

const DEFAULT_INTERVAL_MS = Number(process.env.FOLLOWUP_POLL_MS || 30000);
const MAX_ATTEMPTS = 5;
const QUIET_START = 20;
const QUIET_END = 8;
const STALE_PROCESSING_MS = 10 * 60 * 1000;

const STATUS = Object.freeze({
  PENDING: 'pending',
  PROCESSING: 'processing',
  QUEUED: 'queued',
  SENT: 'sent',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  CANCELLED: 'cancelled',
});

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

function backoffHours(attempt) {
  const n = Math.max(1, Number(attempt) || 1);
  return Math.min(24, 2 ** (n - 1));
}

function inQuietHours(date, timezone) {
  try {
    const hour = Number(new Intl.DateTimeFormat('en-US', {
      hour: 'numeric', hour12: false, timeZone: timezone || 'America/Chicago',
    }).format(date));
    return hour >= QUIET_START || hour < QUIET_END;
  } catch {
    const hour = date.getHours();
    return hour >= QUIET_START || hour < QUIET_END;
  }
}

function nextQuietHoursRelease(date, timezone) {
  const now = date instanceof Date ? date : new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric', hour12: false, timeZone: timezone || 'America/Chicago',
      minute: 'numeric',
    }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value);
    const minute = Number(parts.find((p) => p.type === 'minute')?.value);
    if (!Number.isFinite(hour)) return new Date(now.getTime() + 4 * 3600 * 1000);
    if (hour >= QUIET_START) {
      const hoursUntilEight = (24 - hour + QUIET_END) - (minute / 60);
      return new Date(now.getTime() + hoursUntilEight * 3600 * 1000);
    }
    if (hour < QUIET_END) {
      const hoursUntilEight = QUIET_END - hour - (minute / 60);
      return new Date(now.getTime() + hoursUntilEight * 3600 * 1000);
    }
    return new Date(now.getTime() + 4 * 3600 * 1000);
  } catch {
    return new Date(now.getTime() + 4 * 3600 * 1000);
  }
}

function followupCopy(lead, customer) {
  const intent = lead.lead_intent || 'UNKNOWN';
  const name = customer.full_name ? ` ${customer.full_name.split(' ')[0]}` : '';
  switch (intent) {
    case 'SELL':
      return `Hi${name}, this is a quick follow-up about listing your property${lead.preferred_location ? ` in ${lead.preferred_location}` : ''}. Reply STOP to opt out. Would you like to book a valuation?`;
    case 'RENT':
      return `Hi${name}, checking in on your rental search${lead.preferred_location ? ` in ${lead.preferred_location}` : ''}. Reply STOP to opt out. Want me to share current listings?`;
    case 'RENT_OUT':
      return `Hi${name}, following up on listing your rental. Reply STOP to opt out. I can schedule a property-management consult.`;
    case 'INVEST':
      return `Hi${name}, following up on your investment inquiry. Reply STOP to opt out. An investment specialist can walk through options.`;
    case 'BUY':
      return `Hi${name}, following up on homes${lead.preferred_location ? ` in ${lead.preferred_location}` : ''}. Reply STOP to opt out. I can share matching listings or book a consultation.`;
    default:
      return `Hi${name}, just checking in from our team. Reply STOP to opt out. Are you looking to buy, sell, rent, or invest?`;
  }
}

function mapDeliveryStatus(delivery) {
  if (!delivery) return STATUS.FAILED;
  if (delivery.status === STATUS.SENT || delivery.status === 'sent') return STATUS.SENT;
  if (delivery.status === STATUS.QUEUED || delivery.status === 'queued') return STATUS.QUEUED;
  if (delivery.status === STATUS.SKIPPED || delivery.status === 'skipped') return STATUS.SKIPPED;
  if (delivery.status === STATUS.CANCELLED || delivery.status === 'cancelled') return STATUS.CANCELLED;
  return STATUS.FAILED;
}

function deliveryChannel(channel) {
  const raw = String(channel || '').toLowerCase();
  if (raw === 'voice') return 'sms';
  if (raw === 'website') return 'email';
  return raw || 'sms';
}

async function sendResendEmail({ to, subject, text }) {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  const from = String(process.env.RESEND_FROM || '').trim();
  if (!apiKey || !from || !to) return null;
  const { fetchWithTimeout } = require('../http');
  const response = await fetchWithTimeout('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    timeout: 15000,
    body: JSON.stringify({ from, to: [to], subject: subject || 'Aether Realty follow-up', text }),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(json.message || `Resend HTTP ${response.status}`);
    err.code = 'RESEND_HTTP';
    throw err;
  }
  return json.id || null;
}

async function deliver({ client, tenantId, lead, customer, channel, body }) {
  const sendChannel = deliveryChannel(channel);
  if (sendChannel === 'email') {
    if (demoModeEnabled()) return { status: STATUS.SENT, providerMessageId: `demo_email_${crypto.randomUUID()}` };
    if (customer.email && process.env.RESEND_API_KEY) {
      const tenantInfo = await client.query('SELECT name, configuration FROM tenants WHERE id=$1', [tenantId]).catch(() => ({ rows: [] }));
      const tenantName = tenantInfo.rows?.[0]?.name || 'Our Real Estate Agency';
      const tenantAddress = tenantInfo.rows?.[0]?.configuration?.business_address
        || tenantInfo.rows?.[0]?.configuration?.agency_profile?.address
        || 'Licensed Real Estate Brokerage';
      const canSpamFooter = `\n\n---\n${tenantName}\n${tenantAddress}\nTo unsubscribe or update communication preferences, reply with "STOP" or "UNSUBSCRIBE".`;
      const emailBody = `${body}${canSpamFooter}`;
      const id = await sendResendEmail({
        to: customer.email,
        subject: `Following up from ${tenantName}`,
        text: emailBody,
      });
      if (!id) return { status: STATUS.FAILED, error: 'resend_empty_id' };
      return { status: STATUS.SENT, providerMessageId: id };
    }
    return { status: STATUS.SKIPPED, reason: 'email_adapter_not_configured' };
  }
  if (sendChannel === 'whatsapp') {
    const meta = await loadVault(client, tenantId, 'whatsapp');
    const phoneId = meta?.phone_number_id || process.env.META_PHONE_NUMBER_ID;
    const token = meta?.access_token || process.env.META_ACCESS_TOKEN;
    if (phoneId && token) {
      const id = await sendMeta({
        phoneNumberId: phoneId,
        accessToken: token,
        graphVersion: meta?.graph_version || process.env.META_GRAPH_VERSION || 'v21.0',
        to: customer.phone,
        body,
      });
      if (!id) return { status: STATUS.FAILED, providerMessageId: null, error: 'meta_accepted_without_id' };
      return { status: STATUS.SENT, providerMessageId: id };
    }
  }

  const twilio = await loadVault(client, tenantId, 'twilio');
  const accountSid = twilio?.account_sid || process.env.TWILIO_ACCOUNT_SID;
  const authToken = twilio?.auth_token || process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = sendChannel === 'whatsapp'
    ? (twilio?.whatsapp_from || process.env.TWILIO_WHATSAPP_FROM)
    : (twilio?.sms_from || process.env.TWILIO_PHONE_NUMBER);

  if (accountSid && authToken && fromNumber) {
    const sid = await sendTwilio({
      accountSid,
      authToken,
      from: fromNumber,
      to: customer.phone,
      body,
      channel: sendChannel,
    });
    if (!sid) return { status: STATUS.FAILED, error: 'twilio_empty_sid' };
    return { status: STATUS.SENT, providerMessageId: sid };
  }
  if (demoModeEnabled()) {
    return { status: STATUS.SENT, providerMessageId: `demo_${crypto.randomUUID()}` };
  }
  return { status: STATUS.SKIPPED, providerMessageId: null, reason: 'provider_not_configured' };
}

async function cancelForTakeover(client, tenantId, sequenceId, logId) {
  if (logId) {
    await client.query(
      `UPDATE followup_logs SET status='cancelled', error_message='human_takeover' WHERE id=$1 AND status IN ('pending','processing','sending','scheduled')`,
      [logId],
    );
  }
  await client.query(
    `UPDATE followup_sequences
     SET sequence_status='cancelled', pause_reason='human_takeover', processing_started_at=NULL, last_provider_status='cancelled', updated_at=now()
     WHERE id=$1 AND tenant_id=$2`,
    [sequenceId, tenantId],
  );
}

async function releaseStaleLocks() {
  await pool.query(
    `UPDATE followup_sequences
     SET processing_started_at=NULL, updated_at=now()
     WHERE sequence_status='active'
       AND processing_started_at IS NOT NULL
       AND processing_started_at < now() - interval '10 minutes'`,
  );
}

async function reconcileQueuedLog(client, tenantId, log) {
  if (!log || log.status !== STATUS.QUEUED) return log;
  if (!log.provider_message_id) {
    await client.query(
      `UPDATE followup_logs SET status='failed', error_message=COALESCE(error_message,'queued_without_provider_id') WHERE id=$1`,
      [log.id],
    );
    return { ...log, status: STATUS.FAILED };
  }
  const twilio = await loadVault(client, tenantId, 'twilio');
  if (!twilio.account_sid) return log;
  const remote = await getTwilioMessageStatus({
    accountSid: twilio.account_sid,
    authToken: twilio.auth_token,
    sid: log.provider_message_id,
  });
  if (!remote) return log;
  const mapped = mapTwilioMessageStatus(remote.status);
  if (mapped === STATUS.SENT) {
    await client.query(
      `UPDATE followup_logs SET status='sent', sent_at=COALESCE(sent_at, now()), error_message=null WHERE id=$1`,
      [log.id],
    );
    return { ...log, status: STATUS.SENT };
  }
  if (mapped === STATUS.FAILED) {
    await client.query(
      `UPDATE followup_logs SET status='failed', error_message=$2 WHERE id=$1`,
      [log.id, `provider_status:${remote.status}`],
    );
    return { ...log, status: STATUS.FAILED };
  }
  return log;
}

async function advanceAfterSent(client, sequenceId, item) {
  const nextDelay = item.lead_temperature === 'HOT' || item.intent_category === 'HOT' ? '1 day' : '3 days';
  const complete = (item.current_step || 0) >= 4;
  await client.query(
    `UPDATE followup_sequences
     SET current_step=current_step+1, attempt_count=0, last_attempt_at=now(), last_error=null,
         sequence_status=$2, next_followup_at= CASE WHEN $2='completed' THEN NULL ELSE now()+$3::interval END,
         processing_started_at=NULL, last_provider_status='sent', updated_at=now()
     WHERE id=$1`,
    [sequenceId, complete ? 'completed' : 'active', nextDelay],
  );
}

async function reconcileQueuedFollowups() {
  const due = await pool.query(
    `SELECT fl.id, fl.tenant_id, fl.sequence_id, fl.provider_message_id, fl.status, fl.idempotency_key
     FROM followup_logs fl
     WHERE fl.status='queued'
       AND fl.scheduled_at <= now()
     ORDER BY fl.scheduled_at ASC
     LIMIT 50`,
  );
  const results = [];
  for (const row of due.rows) {
    try {
      const processed = await withTenant(row.tenant_id, async (c) => {
        const locked = await c.query(
          `SELECT fl.*, fs.current_step, fs.attempt_count, l.lead_temperature, l.intent_category
           FROM followup_logs fl
           JOIN followup_sequences fs ON fs.id=fl.sequence_id
           JOIN leads l ON l.id=fl.lead_id
           WHERE fl.tenant_id=$1 AND fl.id=$2 AND fl.status='queued'
           FOR UPDATE`,
          [row.tenant_id, row.id],
        );
        if (!locked.rows[0]) return { skipped: true, reason: 'missing' };
        const log = await reconcileQueuedLog(c, row.tenant_id, locked.rows[0]);
        if (log.status === STATUS.SENT) {
          await advanceAfterSent(c, log.sequence_id, locked.rows[0]);
          return { reconciled: true, status: STATUS.SENT };
        }
        if (log.status === STATUS.FAILED) {
          const nextAttempt = (locked.rows[0].attempt_count || 0) + 1;
          if (nextAttempt < MAX_ATTEMPTS) {
            await c.query(
              `UPDATE followup_sequences
               SET attempt_count=$2, last_attempt_at=now(), last_error=$3,
                   next_followup_at=now() + ($4 || ' hours')::interval,
                   processing_started_at=NULL, last_provider_status='failed', updated_at=now()
               WHERE id=$1`,
              [log.sequence_id, nextAttempt, log.error_message || 'provider_failed', String(backoffHours(nextAttempt))],
            );
            return { retried: true, status: STATUS.FAILED };
          }
          await c.query(
            `UPDATE followup_sequences
             SET sequence_status='paused', pause_reason='max_retries', attempt_count=$2, last_error=$3,
                 processing_started_at=NULL, last_provider_status='failed', updated_at=now()
             WHERE id=$1`,
            [log.sequence_id, nextAttempt, log.error_message || 'provider_failed'],
          );
          return { paused: true, status: STATUS.FAILED };
        }
        await c.query(
          `UPDATE followup_sequences
           SET next_followup_at=now() + interval '15 minutes',
               processing_started_at=NULL, last_provider_status='queued', updated_at=now()
           WHERE id=$1`,
          [log.sequence_id],
        );
        return { waiting: true, status: STATUS.QUEUED };
      });
      results.push({ id: row.id, ...processed });
    } catch (error) {
      results.push({ id: row.id, error: error.message, status: STATUS.FAILED });
    }
  }
  return results;
}

async function processDueFollowups() {
  await releaseStaleLocks();
  await reconcileQueuedFollowups();
  const due = await pool.query(
    `SELECT fs.id, fs.tenant_id, fs.lead_id, fs.channel, fs.current_step, fs.attempt_count, fs.timezone
     FROM followup_sequences fs
     WHERE fs.sequence_status='active'
       AND fs.next_followup_at <= now()
       AND (fs.processing_started_at IS NULL OR fs.processing_started_at < now() - interval '10 minutes')
     ORDER BY fs.next_followup_at ASC
     LIMIT 50`,
  );
  const results = [];
  for (const row of due.rows) {
    try {
      const processed = await withTenant(row.tenant_id, async (c) => {
        const claimedSeq = await c.query(
          `UPDATE followup_sequences
           SET processing_started_at=now(), last_provider_status='processing', updated_at=now()
           WHERE tenant_id=$1 AND id=$2 AND sequence_status='active'
             AND next_followup_at <= now()
             AND (processing_started_at IS NULL OR processing_started_at < now() - interval '10 minutes')
           RETURNING id`,
          [row.tenant_id, row.id],
        );
        if (!claimedSeq.rows[0]) return { skipped: true, reason: 'locked' };

        const locked = await c.query(
          `SELECT
                  fs.id AS sequence_id,
                  fs.tenant_id,
                  fs.lead_id,
                  fs.sequence_status,
                  fs.next_followup_at,
                  fs.current_step,
                  fs.channel,
                  fs.attempt_count,
                  fs.timezone,
                  l.lead_intent,
                  l.lead_temperature,
                  l.intent_category,
                  l.lead_status,
                  l.preferred_location,
                  l.customer_id,
                  c.full_name,
                  c.phone,
                  c.email,
                  c.consent_state,
                  (SELECT human_takeover FROM conversations co WHERE co.lead_id=l.id ORDER BY updated_at DESC LIMIT 1) AS human_takeover,
                  t.timezone AS tenant_timezone
           FROM followup_sequences fs
           JOIN leads l ON l.id=fs.lead_id
           JOIN customers c ON c.id=l.customer_id
           JOIN tenants t ON t.id=fs.tenant_id
           WHERE fs.tenant_id=$1 AND fs.id=$2
           FOR UPDATE`,
          [row.tenant_id, row.id],
        );
        if (!locked.rows[0]) return { skipped: true, reason: 'missing' };
        const item = locked.rows[0];
        const sequenceId = item.sequence_id;
        const tz = item.timezone || item.tenant_timezone || process.env.DEFAULT_TIMEZONE || 'America/Chicago';

        if (['appointment_booked', 'converted', 'lost', 'opted_out', 'archived'].includes(item.lead_status)) {
          await c.query(
            `UPDATE followup_sequences SET processing_started_at=NULL, updated_at=now() WHERE tenant_id=$1 AND id=$2`,
            [row.tenant_id, sequenceId],
          );
          return { skipped: true, reason: 'lead_status', status: item.lead_status };
        }
        if (item.human_takeover) {
          await cancelForTakeover(c, row.tenant_id, sequenceId, null);
          return { skipped: true, reason: 'human_takeover', status: STATUS.CANCELLED };
        }
        if (item.lead_status === 'opted_out' || item.consent_state?.[item.channel] === false || item.consent_state?.opted_out_at) {
          await c.query(
            `UPDATE followup_sequences
             SET sequence_status='cancelled', pause_reason='opt_out', processing_started_at=NULL, last_provider_status='cancelled', updated_at=now()
             WHERE id=$1`,
            [sequenceId],
          );
          return { skipped: true, reason: 'opted_out', status: STATUS.CANCELLED };
        }
        if (inQuietHours(new Date(), tz)) {
          const releaseAt = nextQuietHoursRelease(new Date(), tz);
          await c.query(
            `UPDATE followup_sequences
             SET next_followup_at=$2, processing_started_at=NULL, last_provider_status='pending', updated_at=now()
             WHERE id=$1`,
            [sequenceId, releaseAt.toISOString()],
          );
          return { skipped: true, reason: 'quiet_hours', status: STATUS.PENDING };
        }

        const attempt = item.attempt_count || 0;
        const idempotencyKey = `${sequenceId}-step-${item.current_step}-attempt-${attempt}`;
        const channel = deliveryChannel(item.channel);
        const body = followupCopy(item, item);
        const claimed = await c.query(
          `INSERT INTO followup_logs (tenant_id, lead_id, sequence_id, idempotency_key, scheduled_at, channel, message_content, status)
           VALUES ($1,$2,$3,$4,now(),$5,$6,'processing')
           ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
           RETURNING *`,
          [row.tenant_id, item.lead_id, sequenceId, idempotencyKey, channel, body],
        );
        if (!claimed.rows[0]) {
          const existing = await c.query(
            `SELECT status FROM followup_logs WHERE tenant_id=$1 AND idempotency_key=$2`,
            [row.tenant_id, idempotencyKey],
          );
          const existingStatus = existing.rows[0]?.status;
          if (existingStatus === 'sent' || existingStatus === 'delivered') {
            await advanceAfterSent(c, sequenceId, item);
            return { skipped: true, reason: 'duplicate_already_delivered', status: existingStatus };
          }
          if (existingStatus === 'queued') {
            const existingLog = await c.query(
              `SELECT * FROM followup_logs WHERE tenant_id=$1 AND idempotency_key=$2`,
              [row.tenant_id, idempotencyKey],
            );
            const reconciled = await reconcileQueuedLog(c, row.tenant_id, existingLog.rows[0]);
            if (reconciled.status === STATUS.SENT) {
              await advanceAfterSent(c, sequenceId, item);
              return { skipped: true, reason: 'queued_reconciled_sent', status: STATUS.SENT };
            }
            if (reconciled.status === STATUS.FAILED) {
              await c.query(
                `UPDATE followup_sequences
                 SET next_followup_at=now() + ($2 || ' hours')::interval,
                     processing_started_at=NULL, last_provider_status='failed', updated_at=now()
                 WHERE id=$1`,
                [sequenceId, String(backoffHours(attempt + 1))],
              );
              return { skipped: true, reason: 'queued_reconciled_failed', status: STATUS.FAILED };
            }
            await c.query(
              `UPDATE followup_sequences
               SET next_followup_at=now() + interval '15 minutes',
                   processing_started_at=NULL, last_provider_status='queued', updated_at=now()
               WHERE id=$1`,
              [sequenceId],
            );
            return { skipped: true, reason: 'queued_awaiting_provider', status: STATUS.QUEUED };
          }
          if (existingStatus === 'failed' || existingStatus === 'processing' || existingStatus === 'sending') {
            await c.query(
              `UPDATE followup_sequences
               SET next_followup_at=now() + ($2 || ' hours')::interval,
                   processing_started_at=NULL, last_provider_status=$3, updated_at=now()
               WHERE id=$1`,
              [sequenceId, String(backoffHours(attempt + 1)), existingStatus === 'processing' ? STATUS.PROCESSING : STATUS.FAILED],
            );
            return { skipped: true, reason: 'duplicate_in_flight', status: existingStatus };
          }
          await c.query(
            `UPDATE followup_sequences SET processing_started_at=NULL, updated_at=now() WHERE id=$1`,
            [sequenceId],
          );
          return { skipped: true, reason: 'duplicate', status: existingStatus || STATUS.PROCESSING };
        }

        let delivery;
        try {
          delivery = await deliver({
            client: c,
            tenantId: row.tenant_id,
            lead: item,
            customer: item,
            channel,
            body,
          });
        } catch (error) {
          delivery = { status: STATUS.FAILED, error: String(error.message || error).slice(0, 400) };
        }

        const mapped = mapDeliveryStatus(delivery);
        const nextAttempt = attempt + 1;

        if (mapped === STATUS.QUEUED) {
          if (!delivery.providerMessageId) {
            await c.query(
              `UPDATE followup_logs SET status='failed', error_message=$2 WHERE id=$1`,
              [claimed.rows[0].id, delivery.reason || 'queued_without_provider_id'],
            );
            await c.query(
              `UPDATE followup_sequences
               SET attempt_count=$2, last_attempt_at=now(), last_error=$3,
                   next_followup_at=now() + ($4 || ' hours')::interval,
                   processing_started_at=NULL, last_provider_status='failed', updated_at=now()
               WHERE id=$1`,
              [sequenceId, nextAttempt, delivery.reason || 'queued_without_provider_id', String(backoffHours(nextAttempt))],
            );
            return { retried: true, attempt: nextAttempt, status: STATUS.FAILED };
          }
          await c.query(
            `UPDATE followup_logs SET status='queued', provider_message_id=$2, error_message=$3 WHERE id=$1`,
            [claimed.rows[0].id, delivery.providerMessageId, delivery.reason || 'queued_not_sent'],
          );
          await c.query(
            `UPDATE followup_sequences
             SET attempt_count=$2, last_attempt_at=now(), last_error=$3,
                 next_followup_at=now() + ($4 || ' hours')::interval,
                 processing_started_at=NULL, last_provider_status='queued', updated_at=now()
             WHERE id=$1`,
            [sequenceId, nextAttempt, delivery.reason || 'queued_not_sent', String(backoffHours(nextAttempt))],
          );
          return { queued: true, attempt: nextAttempt, status: STATUS.QUEUED };
        }

        if (mapped === STATUS.FAILED && nextAttempt < MAX_ATTEMPTS) {
          await c.query(
            `UPDATE followup_logs SET status='failed', error_message=$2 WHERE id=$1`,
            [claimed.rows[0].id, delivery.error || 'send_failed'],
          );
          await c.query(
            `UPDATE followup_sequences
             SET attempt_count=$2, last_attempt_at=now(), last_error=$3,
                 next_followup_at=now() + ($4 || ' hours')::interval,
                 processing_started_at=NULL, last_provider_status='failed', updated_at=now()
             WHERE id=$1`,
            [sequenceId, nextAttempt, delivery.error || 'send_failed', String(backoffHours(nextAttempt))],
          );
          return { retried: true, attempt: nextAttempt, status: STATUS.FAILED };
        }

        if (mapped === STATUS.SKIPPED || mapped === STATUS.FAILED || mapped === STATUS.CANCELLED) {
          await c.query(
            `UPDATE followup_logs SET status=$2, error_message=$3 WHERE id=$1`,
            [claimed.rows[0].id, mapped, delivery.reason || delivery.error || null],
          );
          if (mapped === STATUS.FAILED && nextAttempt >= MAX_ATTEMPTS) {
            await c.query(
              `UPDATE followup_sequences
               SET sequence_status='paused', pause_reason='max_retries', attempt_count=$2, last_error=$3,
                   processing_started_at=NULL, last_provider_status='failed', updated_at=now()
               WHERE id=$1`,
              [sequenceId, nextAttempt, delivery.error || delivery.reason],
            );
          } else if (mapped === STATUS.SKIPPED) {
            await c.query(
              `UPDATE followup_sequences
               SET attempt_count=$2, last_attempt_at=now(), last_error=$3,
                   next_followup_at=now() + interval '1 day',
                   processing_started_at=NULL, last_provider_status='skipped', updated_at=now()
               WHERE id=$1`,
              [sequenceId, nextAttempt, delivery.reason || 'skipped'],
            );
          }
          return { skipped: true, reason: delivery.reason || mapped, status: mapped };
        }

        await c.query(
          `UPDATE followup_logs SET status='sent', sent_at=now(), provider_message_id=$2 WHERE id=$1`,
          [claimed.rows[0].id, delivery.providerMessageId || null],
        );
        const nextDelay = item.lead_temperature === 'HOT' || item.intent_category === 'HOT' ? '1 day' : '3 days';
        const complete = (item.current_step || 0) >= 4;
        await c.query(
          `UPDATE followup_sequences
           SET current_step=current_step+1, attempt_count=0, last_attempt_at=now(), last_error=null,
               sequence_status=$2, next_followup_at= CASE WHEN $2='completed' THEN NULL ELSE now()+$3::interval END,
               processing_started_at=NULL, last_provider_status='sent', updated_at=now()
           WHERE id=$1`,
          [sequenceId, complete ? 'completed' : 'active', nextDelay],
        );
        return { sent: true, status: STATUS.SENT };
      });
      results.push({ id: row.id, ...processed });
    } catch (error) {
      try {
        await withTenant(row.tenant_id, async (c) => {
          await c.query(
            `UPDATE followup_sequences SET processing_started_at=NULL, last_error=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2`,
            [row.tenant_id, row.id, String(error.message || error).slice(0, 400)],
          );
        });
      } catch { /* ignore unlock errors */ }
      results.push({ id: row.id, error: error.message, status: STATUS.FAILED });
    }
  }
  return results;
}

function startFollowupWorker({ intervalMs } = {}) {
  if (String(process.env.DISABLE_FOLLOWUP_WORKER || '').toLowerCase() === 'true') return null;
  const ms = intervalMs || DEFAULT_INTERVAL_MS;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await processDueFollowups();
    } catch (error) {
      console.error('followup worker error', error.message);
    } finally {
      running = false;
    }
  }, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

module.exports = {
  processDueFollowups,
  startFollowupWorker,
  reconcileQueuedFollowups,
  reconcileQueuedLog,
  inQuietHours,
  followupCopy,
  deliveryChannel,
  backoffHours,
  mapDeliveryStatus,
  STATUS,
  MAX_ATTEMPTS,
  STALE_PROCESSING_MS,
  sendResendEmail,
};
