# Configuration, Precedence & Credential Security

Business Phone Inbox v1.2.0 supports two clean configuration modes:

1. **App-managed (recommended for beginners):** Ordinary Twilio setup happens inside the app's guided Setup Wizard. Credentials are encrypted at rest with AES-256-GCM using `OBP_CREDENTIALS_KEY`.
2. **Environment-managed (advanced / legacy compatible):** Set Twilio credentials directly in host environment variables (`TWILIO_*`). Existing v1.1.x installations continue working with zero changes.

## Precedence rules

- If **any** core Twilio credential environment variable is set (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_VOICE_API_KEY_SID`, `TWILIO_VOICE_API_KEY_SECRET`, `TWILIO_VOICE_TWIML_APP_SID`), **environment mode takes exclusive precedence** and in-app credential editing is locked.
- When no core Twilio env vars are set and `installation_telecom_config` has a saved row, **app-managed mode** is active.
- Kill-switch variables (`TWILIO_LIVE_SEND_ENABLED`, `TWILIO_VOICE_ENABLED`, `ALLOW_NEW_OUTBOUND`, `ALLOW_LIVE_SMS_CAMPAIGNS`): if explicitly set to a non-empty value in the environment, that override wins; when unset/empty, the database flag (default `false`) applies.
- Scheduled messages pin the `account_sid` active when scheduled and refuse to send (`ACCOUNT_CHANGED`) if the connected Twilio account later changes. Pending scheduled messages are limited to a 90-day horizon, 50 per conversation, and 250 per workspace, and creator `send_messages` permission is rechecked at send time.
- On multi-workspace installations, changing shared installation-level Twilio credentials, kill switches, or onboarding state requires an installation telecom administrator (the installation owner or an admin sharing `configure_telecom` governance on the owner's primary workspace; if the original owner is removed after transferring ownership, governance falls back to the earliest-created workspace).

## Environment variable classification

| Variable | Classification | Notes |
| --- | --- | --- |
| `DATABASE_URL` | Required infrastructure | Postgres connection string (private network on Railway) |
| `APP_ORIGIN` | Required / Derived | Public `https://` origin; auto-derived from `RAILWAY_PUBLIC_DOMAIN` when unset |
| `BETTER_AUTH_SECRET` | Generated persistent secret | 32+ chars; seals auth sessions & reauth cookies |
| `OBP_CREDENTIALS_KEY` | Generated persistent secret | 256-bit hex (`<64-hex>` or `v<N>:<64-hex>`); required for app-managed Twilio. Intentionally unsealed on Railway so authorized project admins can back it up separately and run key rotation; shared with `worker` via `${{app.OBP_CREDENTIALS_KEY}}`. |
| `OBP_INSTALL_TOKEN` | Generated persistent secret | One-time token for claiming `/setup` |
| `OBP_CRON_SECRET` | Generated persistent secret | Shared secret for `/api/cron/tick` |
| `OBP_DB_DRIVER` | Optional infrastructure | `pg` for standard/Docker/Railway Postgres; auto-detected for Neon |
| `OBP_CREDENTIALS_PREVIOUS_KEYS` | Rotation only | Comma-separated previous keys (`v1:<64-hex>`) while running `npm run credentials:rotate` |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional feature | Web Push notifications |
| `ALLOWED_USER_EMAILS`, `OBP_ALLOWED_DESTINATION_COUNTRIES`, `MAX_SMS_SEGMENTS_PER_MESSAGE`, `CAMPAIGN_MAX_SENDS_PER_DAY` | Optional / fraud controls | Defaults: allowlist open (invites required), `CA,US`, `4`, `5000` |
| `OBP_CHECK_FOR_UPDATES`, `OBP_UPDATE_REPOSITORY` | Optional feature | Off by default |
| `TWILIO_*`, `ALLOW_NEW_OUTBOUND`, `ALLOW_LIVE_SMS_CAMPAIGNS` | Advanced override | Leave blank for in-app Setup Wizard |
| `OBP_TEST_AUTH_SECRET`, `OBP_ALLOW_MOCK_SEND` | Dev/test only | Refused in production |

## Encryption & key rotation

- **Algorithm:** AES-256-GCM (`node:crypto`), 96-bit random IV, 128-bit auth tag, AAD bound to `obp:v<version>:<fieldName>`.
- **Fail closed:** Missing, malformed, repeating-byte, or reused keys (`APP_ORIGIN`, `BETTER_AUTH_SECRET`) refuse encryption/decryption immediately. The app never generates a replacement key.
- **Rotation procedure:**
  1. Generate a new 64-hex key (`openssl rand -hex 32`).
  2. Set `OBP_CREDENTIALS_PREVIOUS_KEYS="v1:<old-hex>"` and `OBP_CREDENTIALS_KEY="v2:<new-hex>"` on both **app** and **worker**.
  3. Run `npm run credentials:rotate`.
  4. Restart app and worker and verify **Settings → Phone connection → Run live check**.
  5. Remove `OBP_CREDENTIALS_PREVIOUS_KEYS` and store the new key securely outside the database.

## App & worker consistency

The web app and background worker need the same `DATABASE_URL`, `OBP_CREDENTIALS_KEY`, `APP_ORIGIN`, and `TWILIO_WEBHOOK_BASE_URL`. The Railway template shares these values through service references. It generates separate `BETTER_AUTH_SECRET` values for the app and worker.

## Backups & recovery

Always back up your PostgreSQL database (`pg_dump`) **and** store `OBP_CREDENTIALS_KEY` separately in a secure secret store or password manager. Restoring a database without the matching key leaves app-managed Twilio credentials safely locked until the original key is restored or Twilio is reconnected.

## Manual fallback

Advanced operators who prefer not to store Twilio credentials in the database can set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, and optional voice variables directly in their host environment (see [Twilio guide](TWILIO.md)).
