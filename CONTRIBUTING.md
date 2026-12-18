# Contributing

Contributions are welcome and reviewed when maintainers have capacity. There is no guaranteed response time (see SUPPORT.md).

## Ground rules

- **No secrets, ever.** No real phone numbers, customer data, screenshots with real data, tokens, or `.env` files. Use fictional `+1 902-555-01xx` numbers and `example.com` addresses in fixtures.
- **Tests travel with changes.** Run `npm run test`, `npm run typecheck`, and `npm run lint` before opening a PR.
- **Keep workspaces separate.** Every new route or query must scope by workspace and check membership/permissions server-side. Add an isolation test.
- **Preserve call and message safeguards.** Webhook signature checks, idempotency keys, kill switches (`TWILIO_LIVE_SEND_ENABLED`, campaign gates), and the rule that this app must never modify Twilio number routing must remain in place. Changes here need especially careful review.
- Keep the dependency surface small. Prefer Postgres-backed jobs over new services.
- By submitting a contribution you agree it is licensed under Apache-2.0 and that you have the right to submit it.
- **Sign-off required.** Every commit must carry a Developer Certificate of
  Origin sign-off (`git commit -s`), certifying the contribution is yours to
  license under Apache-2.0 (DCO v1.1: <https://developercertificate.org/>).
  Contributions without a sign-off will be asked to amend before merge.

For policy changes, run `python3 scripts/legal-pages.py` and check the website and local notices.

## Development setup

```bash
npm ci
cp .env.example .env.local   # tests use an in-memory Postgres (PGlite); no setup needed
npm run test
npm run dev
```

## Adding a telephony provider

Twilio is the supported provider. The SMS surface is isolated behind `SmsProvider` in `lib/twilio/provider.ts`; voice TwiML/token builders live in `lib/voice/`. A new provider should implement the same seams (send, capability detection, webhook verification, reconciliation) without leaking provider types into message/campaign logic. See docs/ARCHITECTURE.md.
