# Railway template

The published Railway template ([Deploy on Railway](https://railway.com/deploy/business-phone-inbox)) uses one Railway
account to provision the app, its Postgres database, and the background worker,
and generate the secrets the app needs. Connect your own Twilio account in the guided setup; environment-managed credentials remain available for existing installations. Source deployment and updates may require GitHub.

> **Previous template verification.** The live Railway template
> (`https://railway.com/deploy/business-phone-inbox`) has been validated with a
> fresh template deployment on Railway for an earlier release (provisioning, generated secrets, private
> networking, database migrations, app/worker startup, auth, and desktop/mobile
> browser checks). Fresh third-party Railway account onboarding/billing and live
> carrier-level Twilio calls or SMS remain unverified until exercised by the
> operator. The updated v1.2.0 template configuration requires verification after publication; the [manual install instructions](INSTALLATION.md) remain available
> as an alternative.

## What the template provisions

| Railway piece | Setting |
| --- | --- |
| `app` service | Built from this repo's `Dockerfile`; starts with `npm run start`; health-checked at `/api/install/status` |
| `postgres` service | Railway-managed Postgres, reachable only inside the project (private networking); verify no external TCP proxy is enabled |
| `worker` service | Same image, starts with `npm run worker` for due scheduled messages |
| Database migrations | `npm run db:migrate` runs as a **pre-deploy** command: if a migration fails, the deploy stops instead of starting a broken app |
| `APP_ORIGIN`, `BETTER_AUTH_URL`, `TWILIO_WEBHOOK_BASE_URL` | Derived from the app's generated Railway domain (`RAILWAY_PUBLIC_DOMAIN`), no manual address typing; set all three to your own domain if you attach one |
| `BETTER_AUTH_SECRET`, `OBP_CRON_SECRET` | Generated once per project (`secret(64)`), sealed (write-only). Worker generates its own sealed `BETTER_AUTH_SECRET`. |
| `OBP_CREDENTIALS_KEY` | Generated once per project (`secret(64)`), **unsealed** so authorized project administrators can back it up separately from database dumps and run `npm run credentials:rotate`; shared with `worker` via `${{app.OBP_CREDENTIALS_KEY}}`. |
| `OBP_INSTALL_TOKEN` | Generated separately and readable by authorized project members so an administrator can claim the installation once. Restrict access to Railway project variables. |
| Web Push keys (`VAPID_*`) | Omitted by default: Railway cannot generate a matched key pair. Notifications stay off until the owner pastes a generated pair (see INSTALLATION.md §2b). Everything else works without them |
| Live sending switches | Omitted by default so database defaults stay `false` until you turn them on in the in-app Setup Wizard or Settings; setting `TWILIO_LIVE_SEND_ENABLED` or `ALLOW_LIVE_SMS_CAMPAIGNS` in service variables overrides the in-app setting. |

Backups: Railway point-in-time recovery and volume snapshots depend on the
plan you choose. The template does not silently include a backup plan; see
[docs/BACKUP.md](BACKUP.md) for the portable `pg_dump` procedure, which works
unchanged on Railway.

## Setup

Deploy via [Deploy on Railway](https://railway.com/deploy/business-phone-inbox) and inspect services and costs before provisioning. Once online, open the generated `https://` address at `/setup`, create your administrator account, and claim the installation with `OBP_INSTALL_TOKEN` from the `app` service variables. Restrict access to project administrators who can read those variables. Follow the guided setup to connect Twilio, choose a number and capabilities, review and approve configuration, and run diagnostics. Complete any provider registration separately. Existing environment-managed installations can continue using service variables. Manual setup remains documented in [docs/INSTALLATION.md](INSTALLATION.md).

## Updates

Review changes and back up before migrating. GitHub access may be required for template updates.
The app also has an optional, off-by-default release check in
Settings → Software updates (see `docs/RELEASING.md`); it never installs
anything by itself.

## Publishing the template

1. Use the published `WCAPWorks/business-phone-inbox` repository and its
   `main` branch for both app and worker. Connect GitHub to the intended
   Railway workspace if the repository is unavailable in the source selector.
2. Use Railway's [template editor](https://docs.railway.com/templates/create)
   to create the app, private PostgreSQL, and worker directly, or apply
   `.railway/railway.ts` to an authorized isolated project with
   `railway config plan` and `railway config apply` and generate a template
   from project settings. Use the configuration above for both paths. Add
   a generated public HTTPS domain for the app and no public domain or TCP
   proxy for Postgres or the worker. Save generators and service references
   in the template, never a prototype's environment values or credentials.
3. The published template URL (`https://railway.com/deploy/business-phone-inbox`)
   has been verified by deploying into a fresh Railway project under the
   authorizing workspace. Keep the manual installation path visible and clearly
   note that fresh third-party Railway account onboarding and live Twilio
   carrier delivery still depend on operator credentials.
4. Keep README, documentation, and the marketing site synchronized with
   `https://railway.com/deploy/business-phone-inbox`.

## Service configuration

The app alone uses the optional railway.app.json settings. Keep its HTTP health check and migrations off the worker. Verify the effective commands on both services.

Before scheduling, verify the `worker` shares the app's `OBP_CREDENTIALS_KEY`, HTTPS origin, webhook base, and any environment-managed Twilio settings or override policies (the template wires these with `${{app.*}}` references). Campaign batches run through authorized app requests. See [installation](INSTALLATION.md) and [configuration](CONFIGURATION.md).
