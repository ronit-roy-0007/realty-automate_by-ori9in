'use strict';

const { pool, withTenant } = require('../../db');
const { loadVault } = require('../credentials');
const { placeTwilioCall } = require('../messaging');
const { assertCanPlaceOutbound, nextCallingWindow, purposeAllowed } = require('./tcpa');
const { persistCallContext } = require('./session');

const DEFAULT_INTERVAL_MS = Number(process.env.OUTBOUND_POLL_MS || 30000);
const MAX_ATTEMPTS = 3;

function demoModeEnabled() {
  return String(process.env.DEMO_MODE || '').toLowerCase() === 'true';
}

async function enqueueOutboundCall({
  client,
  tenantId,
  customerId,
  leadId = null,
  appointmentId = null,
  purpose,
  toPhone,
  scheduledAt = new Date(),
  consentEvidence = {},
}) {
  if (!purposeAllowed(purpose)) {
    const err = new Error('Invalid outbound purpose');
    err.status = 400;
    throw err;
  }
  const { rows } = await client.query(
    `INSERT INTO outbound_call_jobs (
       tenant_id, lead_id, customer_id, appointment_id, purpose, to_phone, status, scheduled_at, consent_evidence
     ) VALUES ($1,$2,$3,$4,$5,$6,'scheduled',$7,$8::jsonb)
     RETURNING *`,
    [tenantId, leadId, customerId, appointmentId, purpose, toPhone, scheduledAt.toISOString(), JSON.stringify(consentEvidence)],
  );
  return rows[0];
}

async function processDueOutboundCalls({ webhookBase } = {}) {
  const due = await pool.query(
    `SELECT * FROM outbound_call_jobs
     WHERE status IN ('queued','scheduled')
       AND scheduled_at <= now()
       AND (next_retry_at IS NULL OR next_retry_at <= now())
     ORDER BY scheduled_at ASC
     LIMIT 20`,
  );
  const results = [];
  for (const job of due.rows) {
    try {
      const processed = await withTenant(job.tenant_id, async (c) => {
        const claimed = await c.query(
          `UPDATE outbound_call_jobs SET status='dialing', last_attempt_at=now(), attempt_count=attempt_count+1, updated_at=now()
           WHERE tenant_id=$1 AND id=$2 AND status IN ('queued','scheduled')
           RETURNING *`,
          [job.tenant_id, job.id],
        );
        if (!claimed.rows[0]) return { skipped: true, reason: 'locked' };
        const current = claimed.rows[0];
        const customer = await c.query('SELECT * FROM customers WHERE id=$1', [current.customer_id]);
        const tenant = await c.query('SELECT timezone, configuration FROM tenants WHERE id=$1', [job.tenant_id]);
        const tz = tenant.rows[0]?.timezone || customer.rows[0]?.timezone || 'America/Chicago';
        const dnc = await c.query(
          `SELECT 1 FROM dnc_numbers WHERE tenant_id=$1 AND normalized_phone=$2 LIMIT 1`,
          [job.tenant_id, current.to_phone],
        );
        try {
          assertCanPlaceOutbound({
            customer: customer.rows[0],
            purpose: current.purpose,
            timezone: tz,
            attemptCount: current.attempt_count,
            maxAttempts: current.max_attempts,
            onDnc: Boolean(dnc.rowCount),
          });
        } catch (error) {
          if (error.code === 'TCPA_HOURS') {
            await c.query(
              `UPDATE outbound_call_jobs SET status='scheduled', scheduled_at=$3, last_error=$4, updated_at=now() WHERE tenant_id=$1 AND id=$2`,
              [job.tenant_id, job.id, (error.retryAt || nextCallingWindow(new Date(), tz)).toISOString(), error.message],
            );
            return { deferred: true, reason: 'calling_hours' };
          }
          await c.query(
            `UPDATE outbound_call_jobs SET status='opted_out', last_error=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2`,
            [job.tenant_id, job.id, error.message],
          );
          return { skipped: true, reason: error.code || 'tcpa' };
        }
        const twilio = await loadVault(c, job.tenant_id, 'twilio');
        const base = webhookBase || process.env.PUBLIC_BASE_URL || process.env.WEBHOOK_PUBLIC_URL;
        const url = base ? `${String(base).replace(/\/$/, '')}/webhooks/voice/twilio?tenant=${job.tenant_id}&purpose=${current.purpose}&job=${job.id}` : null;
        if (!url && !demoModeEnabled()) {
          await c.query(
            `UPDATE outbound_call_jobs SET status='failed', last_error='PUBLIC_BASE_URL missing', updated_at=now() WHERE tenant_id=$1 AND id=$2`,
            [job.tenant_id, job.id],
          );
          return { failed: true, reason: 'public_url' };
        }
        const sid = await placeTwilioCall({
          accountSid: twilio.account_sid,
          authToken: twilio.auth_token,
          from: twilio.voice_from || twilio.sms_from,
          to: current.to_phone,
          twimlUrl: url,
        });
        await persistCallContext({
          tenantId: job.tenant_id,
          from: current.to_phone,
          to: twilio.voice_from || twilio.sms_from,
          callSid: sid,
          direction: 'outbound',
          purpose: current.purpose,
        }).catch(() => null);
        await c.query(
          `UPDATE outbound_call_jobs SET status='in_progress', provider_call_id=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2`,
          [job.tenant_id, job.id, sid],
        );
        return { dialed: true, sid };
      });
      results.push({ id: job.id, ...processed });
    } catch (error) {
      results.push({ id: job.id, error: error.message });
    }
  }
  return results;
}

function startOutboundCallWorker({ intervalMs } = {}) {
  if (String(process.env.DISABLE_OUTBOUND_WORKER || '').toLowerCase() === 'true') return null;
  const ms = intervalMs || DEFAULT_INTERVAL_MS;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await processDueOutboundCalls();
    } catch (error) {
      console.error('outbound call worker error', error.message);
    } finally {
      running = false;
    }
  }, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

async function recordRequestedCallback(client, tenantId, { customerId, leadId, phone, when }) {
  await client.query(
    `UPDATE customers SET consent_state = consent_state || jsonb_build_object('voice', true, 'callback_requested_at', now()) WHERE tenant_id=$1 AND id=$2`,
    [tenantId, customerId],
  );
  return enqueueOutboundCall({
    client,
    tenantId,
    customerId,
    leadId,
    purpose: 'requested_callback',
    toPhone: phone,
    scheduledAt: when ? new Date(when) : new Date(),
    consentEvidence: { source: 'customer_request' },
  });
}

module.exports = {
  enqueueOutboundCall,
  processDueOutboundCalls,
  startOutboundCallWorker,
  recordRequestedCallback,
  MAX_ATTEMPTS,
};
