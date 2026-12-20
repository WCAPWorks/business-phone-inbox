# Architecture decision record

## Product

**Business Phone Inbox**, "Your business calls and texts. All in one place."
Free, open-source business phone software for calls, texts, voicemail and team collaboration. Originally built by WCAP Works. The maker operates no hosted instance for independent users.

## Deployment options evaluated

| Option | External accounts | Verdict |
| --- | --- | --- |
| A. Railway-style consolidated (app + managed Postgres, one platform) + Twilio | 2 (hosting, Twilio) with built-in authentication | **Primary recommendation** |
| B. Node + Neon Postgres + Twilio | 3 | Optional database alternative |
| C. Cloudflare / Supabase / Fly / Render equivalents | 2–3 | Viable; Next.js server features + Web Push + Voice SDK favor a conventional Node host, so no advantage found |
| D. Portable Docker (app + Postgres + worker containers) | 1 (Twilio) + wherever you run Docker | **Secondary / fully portable** |

Decision: **ship Option D artifacts (Dockerfile + Compose) that also run unchanged on Option A platforms.** The app must not depend on any one host: database access goes through `pg` for standard Postgres URLs and the Neon HTTP driver only when `DATABASE_URL` is a Neon URL; scheduling is Postgres-backed (no Redis/queue service); attachments live in Postgres (fine at small-business scale, with an export path); scheduled messages run from the included worker or the `/api/cron/tick` endpoint.

Realistic fixed costs (before telecom usage): roughly US$0–15/mo for a tiny deployment on introductory/free allowances, settling to about US$5–15/mo for always-on app + Postgres at small-team scale, depending on provider and region. Telecom usage (per segment/minute) is separate and billed by Twilio. Free tiers change and may not permit commercial production use, check current provider terms; this project does not promise permanently free infrastructure.

## System shape

- **App:** Next.js (App Router) + TypeScript. One deployable; no microservices.
- **Data:** Postgres via Drizzle. Membership-checked workspace scoping on every query. SQL migrations in `db/migrations/` (idempotent, additive).
- **Auth seam:** `getAppSession()` returns `{user:{id,email,name}}`. Self-managed Better Auth (passkeys + TOTP MFA) is the only auth provider. See AUTH.md.
- **Telephony:** Twilio only. SMS behind `SmsProvider` (`lib/twilio/provider.ts`); voice TwiML/token builders in `lib/voice/` (outbound, inbound, cellular, preflight kept separate). Runtime credentials follow `environment > app > unconfigured` precedence, with optional AES-256-GCM encrypted in-app storage keyed by `OBP_CREDENTIALS_KEY`. Safe IncomingPhoneNumber updates are isolated strictly to `lib/twilio/provisioning.ts` behind administrator confirmation, live re-read drift checks, external-routing conflict protection, and snapshot rollback. The app never purchases, releases, or ports numbers.
- **Background work:** `lib/jobs/scheduled.ts` claims due rows with conditional updates; run `npm run worker` or cron `POST /api/cron/tick` with `OBP_CRON_SECRET`.
- **Push:** Web Push (VAPID) generated per installation; payloads exclude message text and never cache authenticated content in the service worker.

## Data model additions (0012_platform.sql)

`installation_state` (singleton bootstrap claim), workspace voice settings on `businesses`, invitation token hashes/expiry/revocation, conversation assignment/status/pin/priority, `conversation_notes` (internal-only table, no send path), `saved_replies`, `scheduled_messages`, `contacts`, `voicemails`.

## Non-goals

No billing/subscriptions, no multi-provider telephony, no AI features, no central WCAP service of any kind, no native mobile app in this release.
