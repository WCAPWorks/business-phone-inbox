# Changelog

All notable changes to Business Phone Inbox are recorded here. Versions follow
[Semantic Versioning](https://semver.org): the format is
`MAJOR.MINOR.PATCH`, breaking changes bump MAJOR, backward-compatible
features bump MINOR, and fixes bump PATCH. Database migrations are additive;
back up your data before upgrading. See
[docs/RELEASING.md](docs/RELEASING.md) for how releases are made and how
installations update.

## [1.2.0] — 2026-12-20

### Added

- **Guided onboarding wizard** (`/w/[slug]/onboarding`): 5-step administrator setup flow for connecting Twilio, discovering existing phone numbers, choosing messaging/voice capabilities, reviewing a configuration plan, and running diagnostics—with pause/resume/skip support, explicit confirmation before provider changes, and no automatic number purchases.
- **Encrypted in-app credential storage** (migration `0018_telecom_onboarding.sql`): stores optional runtime-managed Twilio credentials encrypted with AES-256-GCM using a dedicated external `OBP_CREDENTIALS_KEY`, key versioning, rotation support (`npm run credentials:rotate`), fail-closed startup/runtime checks, masked summaries, and 15-minute administrator re-authentication. Existing environment-managed installations remain operational with `environment > app > unconfigured` precedence.
- **Safe automatic Twilio provisioning**: read-only phone number discovery with pagination and cross-workspace conflict checks, dry-run configuration plan review with live re-read drift detection (`STALE_PLAN`), idempotent TwiML App/API key handling, partial-failure reporting, external receptionist preservation, and safe snapshot rollback that skips fields modified externally.
- **Connection Diagnostics Centre** in Settings: 10-check status dashboard distinguishing live vs cached checks and configuration validity from end-to-end delivery, sanitized shareable diagnostic reports, `$0` synthetic webhook and voice config checks, and charge-disclosed opt-in test SMS respecting all destination and opt-out controls.
- **Plain-English error system**: shared error translator (`lib/errors/plain-english.ts`) and accessible `ErrorNotice` component explain Twilio codes, HTTP statuses, and app errors for non-technical business owners while tucking sanitized technical details inside a collapsible disclosure.
- **Documentation & deployment helpers**: added `docs/BEGINNER-GUIDE.md`, `docs/CONFIGURATION.md`, and `docs/ENGINEERING-V1.2.md`; updated `.railway/railway.ts`, `docker-compose.yml`, `.env.example`, `scripts/generate-env.mjs`, and `scripts/doctor.mjs` to generate and verify `OBP_CREDENTIALS_KEY` and share configuration between app and worker.

### Fixed / refined

- **Workspace accent colour synchronization**: fixed root CSS variable cascade across `:root` and `[data-workspace-shell]` in light/dark themes, prevented preview clearing on swatch selection, added `updatedAt` sequence reconciliation against stale responses, cross-tab `BroadcastChannel` sync, visibility-aware polling sync, and workspace switch isolation.
- **Performance & interaction polish**: removed `key={pathname}` layout remounting in `WorkspaceMain` (and aligned `lg:pl-[96px]`), parallelized inbox/thread server queries, introduced workspace-scoped client caching cleared on switch/logout, added zero-flash optimistic message sending, scroll-anchored "Load earlier messages", debounced composer drafts, rAF-throttled scroll/viewport handlers, fixed `BottomSheet` re-open behavior with swipe-down dismiss, delayed loading skeleton (`loading.tsx`), and bumped service worker shell to `obp-shell-v5`.
- **Job safety**: `scheduled_messages` pins `account_sid` (migration `0018`) and refuses to send if the configured Twilio account changes (`ACCOUNT_CHANGED`). Added `worker_heartbeats` tracking.
- **Settings cleanup**: consolidated duplicate version footer lines to use `APP_VERSION` consistently and cleared workspace cache on sign-out.
- **Security hardening & dependency updates**: upgraded `next` and `eslint-config-next` to `16.5.3` and overrode transitive `axios` to `^1.22.0` (with regenerated lockfile and SBOM). Added Postgres-backed per-user rate limits for install claim failures (resistant to spoofed `X-Forwarded-For`, without globally locking out legitimate founders), preflight tokens, campaign creation/imports, and campaign burst caps, plus bounded in-memory limits for mobile auth/invite/reauth endpoints. Hardened mobile session absolute lifetime (90 days), allowlist revocation, password-reset revocation, and unverified-account auto-claim checks. Tightened cross-tenant isolation across Twilio account number listing/discovery, phone SID uniqueness, greeting URL validation, installation-wide telecom admin authorization (with ownership-transfer fallback to earliest workspace), and campaign suppression counting. Enforced RBAC on workspace campaign/usage pages and API routes, campaign post-approval timestamp ordering, latest-importer separation of duties (preserving solo-operator self-approval), transactional imports with in-transaction duplicate checking, mid-send kill-switch pausing, manifest drift checks on resume, and send-time destination checks. Enforced transactional scheduled-message limits (90-day horizon, 50/conversation, 250/workspace) and send-time permission recheck. Hardened `public/sw.js` (`obp-shell-v5`), made `GET /api/voicemails/[id]/audio` read-only with `same-origin` CORP and cross-site rejection, disabled Git credential persistence in `dependency-checks.yml`, and replaced bare `assert` checks in `scripts/efficiency-concurrency.py`. See `docs/SECURITY-REMEDIATION-V1.2.0.md` for the full advisory record and finding dispositions.

### Upgrade notes

Migration `0018_telecom_onboarding.sql` is purely additive and backward-compatible. Existing installations do not need to repeat onboarding and continue using existing environment variables without changes. To use in-app Twilio credential management, set the same `OBP_CREDENTIALS_KEY` (32+ bytes, e.g. generated via `npm run env:generate`) on both the app and worker before saving credentials.

## [1.1.2] — 2026-12-18

- Gate inbound browser-voice token polling so `/api/voice/inbound-token` is only requested when Twilio Voice credentials (`TWILIO_ACCOUNT_SID`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_TWIML_APP_SID`) are configured, eliminating console 403 noise on unconfigured workspaces.
- Publish and verify the one-click Railway deployment template (`https://railway.com/deploy/business-phone-inbox`), update `Deploy on Railway` links and installation documentation, and add favicons to static legal pages.

## [1.1.1] — 2026-12-18

- Refresh the responsive website, setup and sign-in captures, provider cost warnings and backup instructions. Keep the worker aligned with the application origin.
- Run migration 0017 before serving traffic. First claim now requires the displayed operator notice version. Existing installations are not asked to reclaim.
- Enforce destination rules on delivery and cellular legs. Route unanswered calls through signed browser and forwarding callbacks. Target up to ten browser identities.
- Updated semver dependencies and SBOM. Configure messaging credentials on the worker. Use railway.app.json only for the web service.
- Added local Legal & About and GitHub Pages notices.

### Website and application

- Updated the app icons, website previews and mobile layout.
- Clarified safety information, third-party credits, account privacy and support.

### Upgrade notes

Operators upgrading from 1.1.0 should also note migrations 0015 (per-workspace
accent colour, default unchanged) and 0016 (contacts backfilled from
existing conversations; nothing to configure, it is automatic).

For calls and texts, outbound destinations now default to Canada/US ordinary
numbers (set `OBP_ALLOWED_DESTINATION_COUNTRIES` to widen), every
call leg is capped at one hour (`VOICE_MAX_DURATION_SECONDS`), push
notification text no longer includes customer names or numbers,
mobile logout revokes the refresh token even after access expiry,
and the Docker Compose database password must now be set explicitly.

### Fixed / hardened

- Fail-closed database environment guard: migrations, tests, the
  worker, and development processes refuse databases that do not
  match their declared environment, verified before connecting and
  again against a database-side identity stamp. Production
  migrations from a workstation require explicit confirmation.
- Revoked or expired invitations can no longer be claimed by
  signing in; email-keyed claims require a verified email where the
  provider reports verification, and email-bound token invites must
  be claimed by the invited address.
- Member management enforces an actor/target role hierarchy; sign-out
  revokes the server session; removing a member revokes their web
  and mobile sessions.
- Telecommunications fraud controls: destination-country and
  premium-rate policy on every paid path, `<Dial>` duration caps on
  outbound, cellular, conference, and forwarded legs, forwarding
  numbers can no longer be the business's own numbers, missing
  spend permissions enforced on SMS/voice routes, and account
  checks added to the remaining status webhooks.
- Campaign transitions are status-guarded; scheduled messages
  validate attachments at creation and isolate per-row failures;
  send replays no longer report failed or unknown sends as sent.
- Read endpoints stop oversharing: pending invites, provider phone
  IDs, forwarding targets, and campaign recipient lists are gated
  or redacted by role. Audit rows carry their workspace.
- Voicemail audio serving gained response hardening and bounded,
  timed provider fetches; Twilio media redirects are host-allowlisted.
- Password minimum raised to 12 characters; TOTP backup-code endpoint
  rate-limited like TOTP; installer token must be 32+ characters in
  production.
- Renamed to Business Phone Inbox before the first public release.
  Internal identifiers (environment variables, cookies, PWA app id,
  deep-link scheme) are unchanged for compatibility.
- Performance: read-only fast paths avoid a write transaction on
  ordinary authenticated requests; inbox and worker polling are
  visibility-aware with backoff. See docs/PERFORMANCE.md.
- Dialogs and sheets render above mobile
  navigation; employee names resolve cleanly (never raw IDs);
  business-number blocks apply only to identical
  source/destination numbers (forwarding loop protection unchanged);
  mobile navigation is Messages / Calls / New / Contacts / More with
  Recents/Voicemail tabs and a plain explanation when voicemail is
  handled outside the app.
- Workspace accent colours (migration 0015): chosen at setup,
  changeable in Settings → Business & calls; brand shades derive per
  appearance.
- Contacts sync: people who text or are texted now appear in Contacts
  automatically (migration 0016 backfills existing conversations).
- Campaign screens: human totals (Sent includes delivered) and
  localized dates; long brand/name text wraps inside its card on
  narrow screens.

## [1.1.0]

### Added

- Settings → Software updates: shows the installed version. An optional,
  off-by-default check (`OBP_CHECK_FOR_UPDATES=true`) asks GitHub for the
  newest public release version only, no installation identifier, customer
  data, or credentials are sent, and nothing installs automatically.
- Railway template definition (`.railway/railway.ts`): app + Postgres +
  worker in one project, sealed generated secrets that stay stable across
  redeploys, migrations as a pre-deploy step, health checks. See
  `docs/RAILWAY-TEMPLATE.md`.
- Worker `--once` mode for cron-scheduled deployments.
- Plain-Node installation path documented alongside Docker and Railway.

### Fixed / hardened

- Campaign create/import/recipients/send/test-send now require the
  Manage campaigns permission; approve/invalidate require Approve campaigns,
  and the approver must differ from the creator when another approver exists
  (solo operators still work). Previously these endpoints relied on
  membership alone.
- Hard deletes of conversations and messages are owner/admin-only in both
  the API and the interface.
- Installation claim is rate-limited per IP (5 failures / 10 minutes).
- Better Auth credential endpoints get explicit rate limits.
- Scheduled sends re-verify suppression and creator membership at run time;
  suppression is consulted after deduplication; inbound ringing only targets
  active operators.
- CSV exports neutralize spreadsheet formula injection; login redirects can
  no longer use backslash tricks to leave the app.
- Plain-English onboarding fixes: setup hints, team list shows names and
  emails, invite page explains itself, new-conversation screen explains
  instead of silently redirecting, install prompt dismissal gives feedback,
  Twilio checklist steps rewritten in ordinary language.

### Removed

- The app now uses Better Auth. Set `BETTER_AUTH_SECRET` for production.

### Database

- No schema changes. Migrations remain `0001`–`0013`; upgrading from 1.0.0
  runs no new migration and preserves all data.

## [1.0.0]

Initial features include two-way SMS/MMS shared inbox, browser and
cellular calling, optional inbound ringing/forwarding/voicemail with
external-receptionist preservation, workspaces and roles, contacts,
campaigns with approval safeguards, usage and exports, installable PWA,
self-managed Better Auth with passkeys and TOTP MFA, secure first-run
bootstrap, Docker Compose and consolidated-host deployments.
