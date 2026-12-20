# Backups, exports, and recovery

## What to back up

PostgreSQL contains application data including workspaces, memberships, conversations, messages, attachments (stored in the database), calls, campaigns, voicemail details, push subscriptions, settings, and (if configured in the app) encrypted Twilio credentials. Protect deployment secrets, especially `OBP_CREDENTIALS_KEY`, separately from database dumps: without that exact key, encrypted credentials cannot be decrypted after a restore. Environment configuration and provider settings should also be backed up separately. Twilio holds voicemail audio. Database dumps contain metadata and cannot restore those recordings.

## Database backup (Postgres)

```bash
# Docker Compose
docker compose exec -T db pg_dump -U obp -d obp -Fc > obp-backup-$(date +%F).dump

# Any Postgres URL
pg_dump "$DATABASE_URL" -Fc > obp-backup-$(date +%F).dump

# Restore into an empty database
pg_restore --exit-on-error -d "${EMPTY_RESTORE_DATABASE_URL:?set a separate empty target}" obp-backup-YYYY-MM-DD.dump
```

Schedule dumps with your platform's backup tooling and copy them off-box. **Test a restore** in an isolated database before you need one.

## In-app exports

Settings → Usage & exports (owners/admins) downloads contacts, messages, or calls as CSV (capped at 5,000 rows per export, flagged when truncated). Exports never include credentials or tokens. Use them for portability checks, not as a full backup (attachments and settings are not in CSV).

## Moving installations

1. Back up the old database and prepare an empty target.
2. Restore the dump into the empty target, then run `npm run db:migrate` against that target.
3. Preserve `OBP_CREDENTIALS_KEY` (and `OBP_CREDENTIALS_PREVIOUS_KEYS` if mid-rotation) on both the app and worker so encrypted credentials remain readable; see [docs/CONFIGURATION.md](CONFIGURATION.md) for key rotation. Rotate secrets that changed hosts (install token is spent by then; rotate Twilio keys/VAPID if they were ever shared). Update `APP_ORIGIN`/`TWILIO_WEBHOOK_BASE_URL` and Twilio webhooks to the new origin. Re-point the number's messaging webhook; voice webhooks only if you intentionally use `in_app` mode.
4. Re-enable push on devices (subscriptions are endpoint-bound; users may need to re-allow notifications).

## Retention & deletion

Delete conversations/contacts from the UI; database-level retention (purging old messages/attachments) is an operator SQL task, back up first, and remember Twilio keeps its own provider-side records under its retention terms.

Attachment retention specifics: uploaded images are capped at 1 MB (JPEG/PNG/GIF sniffed by content, never by filename) and stored in Postgres; unreferenced drafts are pruned after 24 hours whenever anyone uploads again; images attached to messages are retained until their conversation is deleted. Inbound carrier media is streamed through the app on demand and is not copied into storage. Backups include attachments stored in the database: treat dump files as confidential and encrypt them at rest.

## Check your backup

Restore to an isolated, empty database. Compare record counts and sample attachments, run `npm run db:migrate` and check the result with `npm run doctor`. Protect backups as carefully as the live database. A copy of the database cannot restore recordings or incoming media held by Twilio.
