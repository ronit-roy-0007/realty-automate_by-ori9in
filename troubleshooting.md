# Troubleshooting

## n8n command is blocked on Windows

Use `n8n.cmd` and `npm.cmd` when PowerShell execution policy blocks `.ps1` shims. Do not weaken the machine policy solely for this project.

## RLS returns no rows

Confirm the request has a trusted tenant context or authenticated JWT claims, the tenant membership exists, and the database role is not unintentionally using an elevated bypass-RLS role.

## Duplicate event conflict

Treat a duplicate external event as an idempotent replay. Look up the existing `webhook_events` row and return its correlation/result state; do not repeat side effects.

## Calendar conflict

Never retry event creation blindly. Re-read availability, use the database appointment exclusion constraint and offer a new slot after a conflict.

## Provider credentials

Missing or invalid credentials are expected in Phase 1. Use mock payloads and mock HTTP responses until the relevant provider account is authorized.
