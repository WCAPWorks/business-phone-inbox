# Releasing and updating

Business Phone Inbox uses semantic versioning, Git tags, and GitHub releases.
There is no WCAP-operated update service, licensing server, or telemetry:
installations update only when their owner chooses, through their own
hosting method.

## Versioning rules

- Format: `MAJOR.MINOR.PATCH` (see https://semver.org).
- **PATCH**, fixes only, no behavior or schema change beyond additive fixes.
- **MINOR**, backward-compatible features. Schema changes, when needed,
  are additive migrations only.
- **MAJOR**, breaking changes (rare; requires a dedicated migration guide).
- The version appears in three places and must agree: `APP_VERSION` in
  `lib/constants.ts`, `version` in `package.json`, and the Git tag
  `vX.Y.Z`. Settings shows the installed version at the bottom of Settings
  and under Settings → Software updates.

## Release branch discipline

- The branch Railway templates deploy from (`main` in
  `.railway/railway.ts`) is the release branch. **Only tested,
  release-ready changes land there**, unfinished development commits must
  never become customer updates automatically.
- Work happens on feature branches and merges to `main` only after tests,
  typecheck, lint, and build pass.
- Database migrations are append-only files in `db/migrations/`, listed in
  `lib/db/migrations.ts`. Never edit a migration that any release has
  shipped: the runner verifies SHA-256 checksums and refuses to continue if
  an applied file changed. Add a new numbered file instead.
- Migrators serialize on a database lock so two replicas redeploying at
  once cannot race (verified: both exit clean). The Postgres driver uses a
  session advisory lock; the stateless Neon HTTP driver uses a lock row
  with owner token, heartbeat, and expiry (lib/db/migration-lock.ts), so
  Neon hosting is protected the same way.
- A failed migration in a pre-deploy command stops the deployment; the
  previous version keeps running. Application rollback does not reverse
  database changes, if a migration is ever suspected bad, restore the
  pre-upgrade backup (docs/BACKUP.md) rather than editing migration files.

## How installations update

- **Railway:** Review the proposed changes and backup plan before redeploying. Check service settings against [the Railway guide](RAILWAY-TEMPLATE.md).
- **Docker Compose:** pull the new version, then
  `docker compose up -d --build` and `docker compose exec app npm run db:migrate`.
- **Plain Node:** pull, `npm ci`, `npm run db:migrate`, rebuild/restart.
- **The in-app check (optional):** Settings → Software updates shows the
  installed version. If the operator sets `OBP_CHECK_FOR_UPDATES=true`, the
  app may ask GitHub's public releases API for the newest version and link
  the release notes. It sends no installation identifier or business data,
  downloads nothing, and installs nothing. Forks can point it at their own
  repository with `OBP_UPDATE_REPOSITORY=owner/repo`.

Back up before updating. Verify accounts, conversations, scheduled messages, attachments, phone settings and access to provider recordings after the update. See [backup and recovery](BACKUP.md).
