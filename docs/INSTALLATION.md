# Installation guide

New to hosting or Twilio? Start with the step-by-step [Beginner Guide](BEGINNER-GUIDE.md). The technical guide below covers all deployment options and environment variables.

## Recommended deployment: Railway + Twilio (2 accounts)

The primary supported deployment is one consolidated host plus Twilio:

- **Railway** (or an equivalent Node + Postgres host): application hosting, PostgreSQL, and the background worker in one account.
- **Twilio**: your phone numbers, texts, and calls in one account.
- **Authentication runs inside the app** (self-managed Better Auth with passkeys and MFA, stored in the same Postgres). No third account, no email service required: administrators share invitation links manually.
- **Scheduled messages** run from Postgres-backed jobs (worker process or the `/api/cron/tick` endpoint). No Redis, no queue service.

Optional push and update checks contact additional services. See [privacy](../PRIVACY.md).

A portable **Docker Compose** install (section 2a) gives the same result on a server you control.

### What it costs (illustrative estimates only, check your host and region)

Fixed infrastructure is separate from phone charges:

| Business size | Hosting + Postgres (Railway-class) | Phone service (Twilio, your account) |
| --- | --- | --- |
| Solo owner | ~$5/mo hobby tier or pay-as-you-go from $0 idle | Number ~$1/mo + per-message/per-minute usage |
| Small team (5) | ~$5–10/mo | Same number cost, usage scales with volume |
| 20 people / multi-location | ~$10–20/mo (larger Postgres/memory) | Same; numbers per location ~$1/mo each |

No per-user software fees, ever: the software is free (Apache-2.0) and every seat is just a login on your own installation. Phone usage is billed by Twilio at their published rates; the app shows estimates, never invoices.

## 1. Prepare secrets (one command)

First, one-time setup on your computer (Node.js 20.19 or newer required):

```bash
npm ci                 # downloads the app's code libraries (one time only)
npm run env:generate
```

This generates the installation token, cron secret, auth secret, credential encryption key (`OBP_CREDENTIALS_KEY`), and Web Push (VAPID) keys, and writes them to `.env.generated.local` (owner-only file, gitignored). Copy each value into your host's environment settings, then delete the file. Secret values are never printed by the script. It refuses to overwrite an existing `.env.generated.local`.

## 2a. Docker Compose (portable)

```bash
cp .env.example .env   # add POSTGRES_PASSWORD (random hex), generated secrets and HTTPS origins
docker compose up -d --build
docker compose exec app npm run db:migrate
docker compose exec app npm run doctor         # plain-language check of the whole configuration
```

Put HTTPS in front (your reverse proxy) and set `APP_ORIGIN` / `TWILIO_WEBHOOK_BASE_URL` to that exact `https://` origin with no trailing slash. Web Push, passkeys, and Twilio webhooks require HTTPS in production.

Migrations are tracked and idempotent: re-running `db:migrate` only applies what is missing, and it refuses to continue if an already-applied file was edited (checksum mismatch).

## 2b. Railway

Use the one-click [Deploy on Railway](https://railway.com/deploy/business-phone-inbox) template to provision the services in one project: the `app` service, `postgres` (reachable only inside the project, never public), and a background `worker` service for scheduled messages. It generates `BETTER_AUTH_SECRET`, `OBP_CREDENTIALS_KEY`, `OBP_INSTALL_TOKEN`, `OBP_CRON_SECRET`, and `POSTGRES_PASSWORD` **once** (Railway preserves generated secrets across redeploys and restarts, so existing logins, passkeys, and encrypted Twilio credentials keep working), shares configuration between `app` and `worker` with service references, runs `npm run db:migrate` automatically before each deploy (a failed migration stops the deploy instead of starting a broken app), and health-checks the app at `/api/install/status`. Full template details: [docs/RAILWAY-TEMPLATE.md](RAILWAY-TEMPLATE.md).

1. **One-click template (recommended):** Open [Deploy on Railway](https://railway.com/deploy/business-phone-inbox), review the services and provider costs, and click Deploy. Once online, open the generated `https://` domain at `/setup`, create your administrator account, and enter the `OBP_INSTALL_TOKEN` from the `app` service variables. You can connect Twilio right inside the guided Setup Wizard that follows; live sending remains off until you turn it on.
2. **Manual setup (alternative):** Create a Railway project with PostgreSQL and two services sourced from this repository. For both services, use the Dockerfile, set `DATABASE_URL` to a reference to the Postgres service's private connection URL, set `OBP_DB_DRIVER=pg`, and provide a generated `BETTER_AUTH_SECRET`. Run `npm run start` on the app and `npm run worker` on the worker. Set the app's pre-deploy command to `npm run db:migrate` and its health check to `/api/install/status`. Add a public HTTPS domain to the app only, and set app installation/cron secrets from step 1 above. Provide the same generated `OBP_CREDENTIALS_KEY` to the app and worker and back it up separately from the database.
3. **Origins & custom domains:** In the template, `APP_ORIGIN`, `BETTER_AUTH_URL`, and `TWILIO_WEBHOOK_BASE_URL` are derived from `RAILWAY_PUBLIC_DOMAIN`. If you deploy manually or later attach your own custom domain, set those three variables explicitly to `https://your-domain` (no trailing slash) and redeploy both `app` and `worker`.
4. **Web Push (optional):** Web Push keys (`VAPID_PRIVATE_KEY` and `NEXT_PUBLIC_VAPID_PUBLIC_KEY`) are **omitted by default** in the template, so notifications stay off until you add them. Generate a pair once on your own computer with `npm run env:generate` and copy `VAPID_PRIVATE_KEY` and `NEXT_PUBLIC_VAPID_PUBLIC_KEY` into the `app` service variables when ready. Nothing else depends on them.
4. Twilio keys come later, in the app's own setup checklist (section 4). Live texting and campaigns default to off until you deliberately turn them on. An explicitly set environment override takes precedence over the in-app setting.
5. When Railway shows the deployment healthy, open the app address and go to `/setup` to claim the installation (section 3).

Review changes and back up before updating. GitHub access may be necessary for source-based deployment and template updates. See [Railway](RAILWAY-TEMPLATE.md).

Neon users may instead set `DATABASE_URL` to a Neon URL and omit `OBP_DB_DRIVER` (the Neon HTTP driver is selected automatically). Attachments are stored in Postgres, which suits small-business volumes without another storage account; see docs/BACKUP.md for volume limits and export options.

## 2c. Plain Node.js (no Docker, on a server you control)

You need Node.js 20.19+ and a reachable PostgreSQL database (version 14+). Put HTTPS in front of the app (your own reverse proxy), sign-in passkeys, push notifications, and Twilio webhooks require it in production.

```bash
npm ci                          # one time: downloads the app's code libraries
npm run env:generate            # writes generated secrets to .env.generated.local
cp .env.example .env.local      # then copy each generated value into .env.local
npm run db:migrate              # creates the database tables (safe to re-run)
npm run build
npm run start                   # serves the app; set APP_ORIGIN to your https:// address
```

Run the background worker in a second terminal (or under your process manager): `npm run worker`. Then run `npm run doctor` for a plain-language configuration check and open `/setup` (section 3). Migrations automatically read `.env.local`, so you do not need to export variables by hand.

For plain Node set DATABASE_URL, OBP_DB_DRIVER=pg, OBP_ENVIRONMENT=production, APP_ORIGIN, BETTER_AUTH_URL and TWILIO_WEBHOOK_BASE_URL before migrating. Use the production host with NODE_ENV=production. Verify the target and back up before upgrades. Supply variables to the worker process explicitly. Unlike Next, tsx does not automatically read .env.local.

For Railway use railway.app.json only on the web service. Confirm the worker has no web health check. For any host, before scheduling share the credential encryption key and HTTPS origins with the worker. If using environment-managed Twilio credentials or policy overrides, provide the corresponding settings to the worker too. Campaigns are initiated separately in the app.

The one-time setup code is the value of `OBP_INSTALL_TOKEN`. Restrict /setup to trusted administrators until claimed. If a database interruption occurs during claim, check /api/install/status and inspect installation_state, businesses and business_memberships before trying again. Back up before repairing partial records.

## 3. Claim the installation and finish setup

1. Open `/setup`. If you are signed out, it asks you to sign in first: tap **Sign in**, create your administrator account there (email + password; you can add a passkey and MFA later under Settings → Security), and you return to `/setup` automatically. No email verification service is required.
2. Review [operator responsibilities](../DISCLAIMER.md) and acknowledge receipt locally. Paste the installation token (`OBP_INSTALL_TOKEN` from your hosting settings), name your business, pick a web address and time zone, and optionally add your business number. The token works exactly once.
3. You land on the **Setup Wizard** (`/w/<slug>/onboarding`), a plain-language guided flow for connecting Twilio (encrypted in your database with `OBP_CREDENTIALS_KEY`), selecting an existing phone number, choosing messaging/voice capabilities, reviewing the webhook plan, and running diagnostics. You can pause and finish later at any time.
4. Invite your team from Settings → Team (expiring, single-use links you share yourself), install the app on your phone (PWA guidance in the app), and send one controlled test text to your own number when ready.

## 4. Connect Twilio and verify (checklist)

Hosting and telecom charges apply. Emergency calls are unsupported. Maintain an alternative. See [Twilio configuration](TWILIO.md). Use the guided setup to connect your account, select an existing number, choose capabilities, review and approve the proposed provider configuration, and run diagnostics. You can also configure credentials and webhooks manually; see the Twilio guide. Enable live sending only when ready, then consider a controlled test to your own phone. Diagnostics alone do not confirm carrier delivery.

Some countries require carrier registration (for example US A2P 10DLC) and lawful consent before texts deliver. Complete Twilio's steps for your jurisdiction, the app cannot do that for you.

**Do not change the number's Voice webhook unless you intend to.** Incoming browser calling is opt-in per workspace (Settings → Business & calls, mode `in_app`). See docs/VOICE-INBOUND.md.

## 5. Team & phones

Settings → Team: create expiring invitation links and share them privately; each works once. Appearance, notifications (install the PWA to the home screen first on iPhone), contacts, usage & CSV exports, and voicemail live in the workspace navigation.

## Troubleshooting

Run `npm run doctor` first, it checks the database, auth secret, webhook URL match, push keys, and Twilio credentials in plain language.

- **"Setup status could not be checked"**, database unreachable or migrations not run. Check `DATABASE_URL`, then run `npm run db:migrate`.
- **Checksum mismatch on migrate**, an applied migration file was edited. Restore the original file or add a new migration; never edit applied ones.
- **Twilio signature errors**, `TWILIO_WEBHOOK_BASE_URL` must exactly equal the public origin Twilio calls (scheme + host, no trailing slash, no path).
- **No notifications on iPhone**, Web Push on iOS needs the installed home-screen app (iOS 16.4+) and a fresh VAPID pair; re-enable in Settings → Notifications.
- **Scheduled messages stuck pending**, the worker isn't running and no cron calls `/api/cron/tick`. Either is fine alone; both together are also safe (claims are atomic).
- **401 on claim**, you are not signed in, or the token does not match `OBP_INSTALL_TOKEN` exactly.
