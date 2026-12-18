# Security guide & threat model

Assumption: attackers will read this source code. Security comes from configuration, authorization checks, and provider verification, never from obscurity.

## Assets & actors

Customer conversations, contact details, voicemail audio, telephony spend, operator accounts. Actors: unauthenticated internet callers, forged webhook senders, malicious or curious workspace members, compromised operator devices, and supply-chain attackers.

## Controls (implemented)

- **Tenant isolation:** every business API resolves membership server-side (`withBusinessJson`) before touching data; object IDs alone never authorize. Covered by workspace-isolation tests.
- **Roles:** owner/admin/manager/member permissions enforced in handlers (`lib/business/permissions.ts`); last-owner protected; ownership transfer is explicit.
- **First setup and invitations.** Use a private installation token and limit access to setup at your proxy. Enforce rate limits there, especially with multiple servers. Local limits use process memory. Replace a compromised token before setup. The final database update allows one claim. Check for partial records after an interruption. Invitations expire and can be revoked.
- **Webhooks:** Twilio signature validation on every telephony webhook (inbound SMS, status, campaign, voice-outbound, voice-inbound, voicemail-status, cellular, preflight), expected-account checks, per-IP/per-SID rate limits.
- **Sends:** kill switches default off; reuse the same request ID to reduce duplicates, and verify uncertain deliveries with Twilio before retrying; ambiguous provider results become `unknown`/`needs_reconciliation` and are **never auto-resent**; opt-outs rechecked at send time; segment budgets enforced.
- **Voice:** outbound destinations are bound to the claimed call row's conversation; inbound tokens minted only in explicit `in_app` mode; no code path modifies phone-number routing (structural guard tests).
- **Media:** uploads validated/prepared server-side; downloads require membership; private bytes are never put in service-worker/shared caches; voicemail audio proxied with server credentials.
- **Push:** subscriptions bound to user IDs, reconciled on account switch/logout; payloads exclude message bodies.
- **Abuse limits:** SMS/voice/campaign rate limits in Postgres (no Redis needed); campaign live-send needs both kill switches plus approval freeze.
- **HTTP:** mutation Origin checks, JSON content-type checks, `no-store` on authenticated JSON.

## Residual risks & operator duties

- Auth provider compromise or open sign-up (restrict sign-ups / set the email gate).
- Toll fraud via stolen Twilio keys, separate restricted keys, rotate on suspicion, set provider spend controls; app limits are not a billing cap.
- Browser ringing limits on mobile PWAs (see VOICE-INBOUND.md), don't promise staff guaranteed background ringing.
- Database/backup exposure, encrypt at rest via your provider, restrict dump access, test restores.
- Dependency vulnerabilities, run `npm audit`, pin updates deliberately, review the SBOM (`docs/sbom.cdx.json`).

## Before changing dependencies

Run `npm audit`, review dependency licenses and scan changes for secrets before sharing code.
