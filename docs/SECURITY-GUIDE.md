# Security guide & threat model

Assumption: attackers will read this source code. Security comes from configuration, authorization checks, and provider verification, never from obscurity.

## Assets & actors

Customer conversations, contact details, voicemail audio, telephony spend, operator accounts. Actors: unauthenticated internet callers, forged webhook senders, malicious or curious workspace members, compromised operator devices, and supply-chain attackers.

## Controls (implemented)

- **Tenant isolation:** every business API resolves membership server-side (`withBusinessJson`) before touching data; object IDs alone never authorize. Installation-wide Twilio credentials, kill switches, and onboarding state require `requireInstallationTelecomAdmin` (on multi-workspace installs, restricted to the installation owner or admins sharing governance on the owner's primary workspace, with earliest-workspace fallback after ownership transfer). Covered by workspace-isolation tests.
- **Roles:** owner/admin/manager/member permissions enforced in handlers and workspace pages (`lib/business/permissions.ts`); last-owner protected; ownership transfer is explicit.
- **First setup and invitations.** Use a private installation token and limit access to setup at your proxy. Enforce rate limits there, especially with multiple servers. Failed install claims are throttled both per-IP in memory (bounded) and per-user in Postgres (`5` failures per 10 minutes, immune to spoofed `X-Forwarded-For` without globally locking out legitimate founders). Replace a compromised token before setup. The final database update allows one claim. Check for partial records after an interruption. Invitations expire, can be revoked, and email-keyed auto-claim requires verified email when the auth provider reports verification.
- **Webhooks:** Twilio signature validation on every telephony webhook (inbound SMS, status, campaign, voice-outbound, voice-inbound, voicemail-status, cellular, preflight), expected-account checks, per-IP/per-SID rate limits using trusted proxy headers (`extractClientIp`).
- **Sends:** kill switches default off; reuse the same request ID to reduce duplicates, and verify uncertain deliveries with Twilio before retrying; ambiguous provider results become `unknown`/`needs_reconciliation` and are **never auto-resent**; opt-outs rechecked at send time (scoped per workspace); segment budgets enforced. Scheduled messages are capped at a 90-day horizon, 50 pending per conversation and 250 pending per workspace (transactional `FOR UPDATE`), and recheck creator `send_messages` permission at send time.
- **Voice:** outbound destinations are bound to the claimed call row's conversation; inbound tokens minted only in explicit `in_app` mode; calling preflight requires active workspace membership with `make_calls` and is rate-limited in Postgres.
- **Media:** uploads validated/prepared server-side; downloads require membership; private bytes are never put in service-worker/shared caches (`obp-shell-v5` caches only allowlisted static paths without `Authorization`, `Set-Cookie`, `no-store`, or `private`); voicemail audio is served read-only with `Sec-Fetch-Site: cross-site` rejection and `Cross-Origin-Resource-Policy: same-origin`.
- **Push:** subscriptions bound to user IDs, reconciled on account switch/logout; payloads exclude message bodies; service worker `postMessage` checks `client.url` origin and sanitizes URL/conversation IDs.
- **Abuse limits:** SMS, voice, preflight, campaign create/import, campaign burst caps (`120/min`, `1000/hr`, `120/campaign/min`), and daily campaign limits run in Postgres (no Redis needed); campaign live-send needs both kill switches, approval freeze, post-approval compliance/test timestamps, and latest-importer separation of duties (solo-operator self-approval preserved).
- **HTTP:** mutation Origin checks, JSON content-type checks, `no-store` on authenticated JSON.

## Residual risks & operator duties

- Auth provider compromise or open sign-up (restrict sign-ups / set the email gate).
- Toll fraud via stolen Twilio keys, separate restricted keys, rotate on suspicion, set provider spend controls; app limits are not a billing cap.
- Browser ringing limits on mobile PWAs (see VOICE-INBOUND.md), don't promise staff guaranteed background ringing.
- Database/backup exposure, encrypt at rest via your provider, restrict dump access, test restores.
- Dependency vulnerabilities, run `npm audit`, pin updates deliberately, review the SBOM (`docs/sbom.cdx.json`).

## Before changing dependencies

Run `npm audit`, review dependency licenses and scan changes for secrets before sharing code.
