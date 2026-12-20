<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/preview/bpi-readme-logo-dark.svg">
    <img alt="Business Phone Inbox" src="docs/preview/bpi-readme-logo-light.svg" width="380">
  </picture>
</p>

<h3 align="center">Your business calls and texts. All in one place.</h3>

<p align="center">
  Free, open-source business phone software for calls, texts, voicemail and team collaboration.<br>
  No software subscriptions. No per-user fees. Bring your own telecommunications account.
</p>

<p align="center">
  <a href="LICENSE">License: Apache-2.0</a> ·
  <a href="https://github.com/WCAPWorks/business-phone-inbox/releases/tag/v1.2.0">Release: v1.2.0</a> ·
  <a href="https://railway.com/deploy/business-phone-inbox">Deploy on Railway</a> ·
  <a href="docs/BEGINNER-GUIDE.md">Beginner guide</a> ·
  <a href="docs/INSTALLATION.md">Advanced install</a> ·
  <a href="docs/CONFIGURATION.md">Configuration</a> ·
  <a href="docs/BRAND.md">Brand &amp; trademarks</a>
</p>

<p align="center">
  <img alt="Business Phone Inbox desktop shared inbox and mobile app preview" src="docs/preview/bpi-github-showcase.webp" width="880">
</p>

Originally built by WCAP Works. Independent installations need no account with WCAP Works, no hosted service, telemetry, license server, or mandatory update check. (An optional, off-by-default peek at the newest public release lives in Settings -> Software updates; see [docs/RELEASING.md](docs/RELEASING.md).) You control your deployment and can use, modify, and redistribute the software under Apache-2.0.

> Provided as-is under [Apache-2.0](LICENSE), without warranty or guaranteed support. See [DISCLAIMER.md](DISCLAIMER.md) and [SUPPORT.md](SUPPORT.md). Telecommunications and hosting charges from your providers still apply. This is not an emergency calling service.

## What it does

- **Shared SMS/MMS inbox**, two-way texting with photos, delivery/failure status, search, unread views, assignments, internal notes, saved replies, scheduled messages, and opt-out handling.
- **Calling**, outbound browser and cellular-callback calls with your business number as caller ID; optional inbound browser ringing, forwarding, business-hours routing, and voicemail. External-receptionist mode preserves numbers routed elsewhere.
- **Workspaces & team**, multiple businesses/locations, expiring one-use invitation links, owner/admin/manager/member roles enforced server-side.
- **Contacts**, lightweight directory linked to conversations/calls, CSV import/export, tags and notes. Not a CRM.
- **Campaigns**, gated bulk SMS with frozen approvals, duplicate protection, suppression checks, and delivery reconciliation. Live sending is off by default behind two kill switches.
- **Usage & exports**, database-backed usage counts and CSV exports of your own data.
- **PWA**, installable on iPhone/Android/desktop home screens, optional notifications, light/dark themes, offline-aware states.

## Deployment configurations

Use the one-click [Deploy on Railway](https://railway.com/deploy/business-phone-inbox) template — then follow the guided in-app Setup Wizard to connect Twilio, pick an existing phone number, review changes before applying, and run diagnostics without editing Twilio environment variables. See the [Beginner guide](docs/BEGINNER-GUIDE.md) or [Advanced installation](docs/INSTALLATION.md) for Docker Compose and plain Node.js:

```bash
npm run env:generate   # creates .env.generated.local (never overwrites existing secrets)
cp .env.example .env   # copy generated values and set your https:// APP_ORIGIN
docker compose up -d --build
docker compose exec app npm run db:migrate
# Open https://YOUR-DOMAIN/setup, create your admin account, and follow the Setup Wizard.
```

Hosting and plain-Node paths: [docs/INSTALLATION.md](docs/INSTALLATION.md). Twilio connection checklist: [docs/TWILIO.md](docs/TWILIO.md). Inbound calling explained: [docs/VOICE-INBOUND.md](docs/VOICE-INBOUND.md).

## Architecture in one paragraph

Next.js + Postgres (Drizzle) monolith; Twilio for texting/calling; self-managed Better Auth with passkeys and TOTP MFA ([docs/AUTH.md](docs/AUTH.md)); Postgres-backed scheduled work via `npm run worker` or `/api/cron/tick`, no Redis, queues, or extra SaaS. Included configurations target consolidated Node + Postgres hosting or Docker Compose. Details and rejected alternatives: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/preview/bpi-architecture-dark.svg">
    <img alt="Business Phone Inbox self-hosted architecture diagram showing employee devices, operator application host, PostgreSQL, Twilio account, and customer phones" src="docs/preview/bpi-architecture-light.svg" width="880">
  </picture>
</p>

## Development

```bash
npm ci
npm run test        # unit/integration (in-memory Postgres; never sends real SMS/calls)
npm run typecheck
npm run lint
npm run dev
```

Tests use fictional numbers and mock providers. Never commit secrets or real customer data. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Project documents

- [Installation](docs/INSTALLATION.md) · [Twilio](docs/TWILIO.md) · [Voice inbound](docs/VOICE-INBOUND.md) · [Auth](docs/AUTH.md) · [Backups](docs/BACKUP.md) · [Security guide](docs/SECURITY-GUIDE.md) · [Brand](docs/BRAND.md)
- [Privacy](PRIVACY.md) · [Security policy](SECURITY.md) · [Support](SUPPORT.md) · [Trademarks](TRADEMARKS.md) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [SBOM](docs/sbom.cdx.json)
- Landing page source: [`website/`](website/index.html) (static GitHub Pages project).

## Status

WCAP Works Inc. publishes Business Phone Inbox v1.2.0 under the Apache License, Version 2.0. Incoming calls in a browser require an open tab. Set up and test forwarding or voicemail for times when nobody can answer. Check calls and texts on your own devices before relying on the service.

## Before connecting a number

[Website](https://wcapworks.github.io/business-phone-inbox/) · [Install](docs/INSTALLATION.md) · [Operator responsibilities](DISCLAIMER.md) · [Privacy](PRIVACY.md) · [Security](SECURITY.md)

You run the service, secure credentials and pay for hosting and Twilio. Emergency calling is unsupported. Maintain a separate emergency phone. First setup records notice version, administrator ID and time locally. See Legal & About in Settings.
