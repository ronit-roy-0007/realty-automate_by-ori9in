# Deployment guide

## Local development

Install Node.js and n8n, provision PostgreSQL or Supabase, copy `.env.example`, and keep `.env` outside version control. Run the migrations and `npm test`. Start n8n with the same encryption key on every restart.

## Hosted n8n

Use a reverse proxy with TLS, a persistent n8n database, encrypted credential storage, execution-data retention limits and backups. Set `WEBHOOK_URL` to the public HTTPS base URL. Separate editor authentication from public webhook access.

## Supabase

Apply migrations in order. Keep the anon key limited to the future authenticated API layer and never expose `service_role` to Next.js browser code. Use a connection pooler for n8n when required by the hosting plan.

## Backups and recovery

Back up the database, n8n encryption key and workflow exports independently. Test restore procedures. Monitor dead-letter events, failed executions, provider error rates and appointment/message idempotency conflicts.
