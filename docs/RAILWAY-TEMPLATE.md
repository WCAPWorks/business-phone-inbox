# Railway template

The planned Railway template uses one Railway
account to provision the app, its Postgres database, and the background worker,
and generate the secrets the app needs. Connect your own Twilio account using the app and service variables. Source deployment and updates may require GitHub.

> **Status: prepared, not yet cloud-validated.** The current definition in
> `.railway/railway.ts` requires validation against Railway's live configuration.
> No fresh-account deploy-button test has been performed.
> Use the [manual install instructions](INSTALLATION.md) while the template
> is unavailable.

## What the template provisions

| Railway piece | Setting |
| --- | --- |
| `app` service | Built from this repo's `Dockerfile`; starts with `npm run start`; health-checked at `/api/install/status` |
| `postgres` service | Railway-managed Postgres, reachable only inside the project (private networking); verify no external TCP proxy is enabled |
| `worker` service | Same image, starts with `npm run worker` for due scheduled messages |
| Database migrations | `npm run db:migrate` runs as a **pre-deploy** command: if a migration fails, the deploy stops instead of starting a broken app |
| `APP_ORIGIN`, `BETTER_AUTH_URL`, `TWILIO_WEBHOOK_BASE_URL` | Derived from the app's generated Railway domain (`RAILWAY_PUBLIC_DOMAIN`), no manual address typing; set all three to your own domain if you attach one |
| `BETTER_AUTH_SECRET`, `OBP_CRON_SECRET` | Generated once per project and sealed (write-only). |
| `OBP_INSTALL_TOKEN` | Generated separately and readable by authorized project members so an administrator can claim the installation once. Restrict access to Railway project variables. |
| Web Push keys (`VAPID_*`) | Left empty on purpose: Railway cannot generate a matched key pair. Notifications stay off until the owner pastes a generated pair (see INSTALLATION.md §2b). Everything else works without them |
| Live sending switches | `TWILIO_LIVE_SEND_ENABLED=false`, `ALLOW_LIVE_SMS_CAMPAIGNS=false`, texting and campaigns stay off until the owner turns them on in service variables |

Backups: Railway point-in-time recovery and volume snapshots depend on the
plan you choose. The template does not silently include a backup plan; see
[docs/BACKUP.md](BACKUP.md) for the portable `pg_dump` procedure, which works
unchanged on Railway.

## Planned setup

Once a template exists, inspect services and costs before provisioning. Use the generated HTTPS address and claim /setup with the token in the app service variables. Restrict access to project administrators who can read it. Follow Settings → Phone connection and configure keys in service variables. Until then use the manual guide.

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
3. Use the template URL Railway returns after creation. Public marketplace
   listing is a separate Railway action. Keep the manual installation path
   visible and describe the template as unverified on a fresh account
   until that flow is exercised. Keep referral and kickback options off.
4. Once the template URL resolves to the correct deployment configuration,
   use it in README and on the marketing site. Do not use a placeholder
   or advertise fresh-account validation.

## Service configuration

The app alone uses the optional railway.app.json settings. Keep its HTTP health check and migrations off the worker. Verify the effective commands on both services.

Before scheduling, set the same app HTTPS origin, webhook base, Twilio messaging keys, send switch and destination and rate policies on the worker as on the app. Use service references for shared values. The worker also needs its own production auth secret for validation. Campaign batches run through authorized app requests. See [installation](INSTALLATION.md).
