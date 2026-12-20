# Security Remediation Record — Business Phone Inbox v1.2.0

## Baseline

- **Scanned public revision:** `public/main` `9c4845b6c1f0ee7d297b2b50a270a5cd2cb95a38` (`package.json` `1.1.2`, `next@16.5.1`, transitive `axios@1.20.0` via `twilio@6.4.0`)
- **Published GitHub release:** `v1.1.2` (`634407f`, published 2026-12-18; unchanged)
- **Remediated branch:** `release-1.2.0` (unpublished candidate; staged for founder review)
- **Verification note:** Independent security scanner advisories were reconciled against GitHub Security Advisories API and the npm registry. Earlier `npm audit` runs showed `0` vulnerabilities because the affected Next.js and Axios advisories were published after the prior audit/release snapshot (or only surfaced in transitive/subsequent advisory batches).

## Authoritative Dependency Advisories

### Axios (`1.20.0` → `1.22.0`, overridden transitively via `twilio@6.4.0`)

- `GHSA-g987-ghpm-49w8` / `CVE-2026-155327` (High, CWE-1289, `>= 1.0.0, < 1.21.0`, patched `1.21.0`): `NO_PROXY` entries do not match equivalent IDN and IPv6 host forms.
- `GHSA-wwgw-vggh-5g74` (High, CWE-200, `>= 1.0.0, < 1.21.0`, patched `1.21.0`): `proxy: false` bypassed by Node's native proxy agent.
- 2026-11-28 `< 1.21.0` advisory batch (patched `1.21.0`):
  - High: `GHSA-96x6-9jq2-jqcp`, `GHSA-6746-99mh-37fc`, `GHSA-2m9r-3c99-8x45`, `GHSA-hxh7-q3v4-r388`, `GHSA-r7r7-378m-mqq3`
  - Medium: `GHSA-hff3-76v2-562j` / `CVE-2026-151519`, `GHSA-h3x3-jpp4-wjp8`, `GHSA-pf25-585g-9hp2`, `GHSA-v49q-r8gq-mv24`, `GHSA-rxwm-8xgm-85qq`
  - Low: `GHSA-v2qg-6486-r9rf`
- `GHSA-mrwp-f3q8-3g9p` / `CVE-2026-116689` (`follow-redirects`, resolved by `axios@1.21.1` bumping `follow-redirects` to `^1.16.2`).
- `GHSA-7fv8-vcrp-2rqm` / `CVE-2026-144332` (Low, CWE-436 / CWE-918, `>= 1.8.0, <= 1.21.1`, patched `1.22.0`): `allowAbsoluteUrls: false` bypass in browsers with slash-only `baseURL`.

### Next.js (`16.5.1` → `16.5.3`, with `eslint-config-next@16.5.3`)

Published 2026-12-15 affecting `>= 16.0.0, <= 16.5.1` (patched `16.5.2`, upgraded to latest 16.5.x LTS `16.5.3`):

- `GHSA-4f2j-f7g9-g3gf` / `CVE-2026-154798` (High, CWE-200): Platform credential disclosure via Server Action redirect chains.
- `GHSA-rq6j-fh97-5944` / `CVE-2026-154808` (High, CWE-552): Unsafe `distDir` exposes private build artifacts and Server Action encryption keys.
- `GHSA-88fg-wmqf-r2vf` / `CVE-2026-154801` (High, CWE-770): Unauthenticated DoS in automatic HEAD handling of streaming Route Handlers.
- `GHSA-8887-pcm3-cj28` / `CVE-2026-154800` (High, CWE-770): DoS in Image Optimization via crafted TIFF.
- `GHSA-7v27-pfr2-q832` / `CVE-2026-154799` (High, CWE-770): DoS in self-hosted image optimization.
- `GHSA-v3w4-h9c5-whmh` / `CVE-2026-154809` (Medium, CWE-863): Authorization bypass in middleware/proxy via duplicate query params.
- `GHSA-v7pf-f7p7-pj9g` / `CVE-2026-154810` (Medium, CWE-79): XSS via cross-origin link prefetch.
- `GHSA-ccxq-p9j9-rxm5` / `CVE-2026-154807` (Medium, CWE-295): Turbopack font fetching trusts compromised CAs.

## 13-Finding Disposition Summary

| # | Original Severity | Area / Location | Disposition | Remediation Applied | Verification Type | Residual Risk |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | High | Axios (`package.json`, `package-lock.json`) | Confirmed (transitive via `twilio@6.4.0`) | Overrode `axios` to `^1.22.0`; regenerated lockfile & SBOM (`docs/sbom.cdx.json`) | Dependency audit (`npm audit`) & SBOM check | Upstream Twilio HTTP client updates |
| 2 | High | Next.js (`package.json`, `package-lock.json`) | Confirmed | Upgraded `next` & `eslint-config-next` to `16.5.3`; regenerated lockfile & SBOM | Dependency audit, clean production build, full Vitest suite | Monitor future Next.js 16.5.x advisories |
| 3 | High | Mobile OAuth/SSO (`lib/auth/mobile.ts`, `lib/business/access.ts`, `lib/auth/better-auth-server.ts`, `app/api/mobile/auth/*`) | Confirmed hardening gaps | Added 90-day `MAX_SESSION_MS`, constant-time `secretsEqual` PKCE pre-check, revocation on allowlist removal & password reset, `auth_email_verified` probe for email-keyed auto-claim, and bounded route rate limits | Behavioural DB + route tests (`tests/security-findings-regression.test.ts`) | Better Auth password reset email remains unconfigured by design |
| 4 | High | Cross-tenant isolation (`lib/business/settings.ts`, `lib/twilio/connection.ts`, `lib/twilio/provisioning.ts`, `app/api/business/twilio-status/route.ts`, `telecom/config`, `onboarding`, `lib/campaigns/sender.ts`) | Confirmed | Added `requireInstallationTelecomAdmin` (with ownership-transfer fallback to earliest workspace), filtered `listAccountNumbers(businessId)`, redacted cross-tenant metadata in `discoverTwilioNumbers`, added SID format/uniqueness & `voicemailGreetingUrl` SSRF guards, scoped `removeBusinessPhone` & `pendingSendCount` suppression join by `business_id` | Behavioural DB tests (positive owner, co-admin, transfer fallback, negative secondary admin, isolation checks) | Shared Twilio account requires operator care when assigning numbers |
| 5 | High | Improper access control (`lib/business/access.ts`, `app/w/[slug]/campaigns/**`, `usage`, `app/api/campaigns/[id]/transition/route.ts`, 15 API routes) | Confirmed | Added `roleHasPermission` redirects on campaign/usage pages, awaited `getCampaignOrThrow` before parallel queries, enforced `manage_campaigns` prior to lookup on transition, enforced membership + `make_calls` on preflight endpoints, added explicit `requirePermission` across 13 additional API routes | Behavioural page redirect & API 403 tests | Review future routes with `requirePermission` |
| 6 | Medium | Uncontrolled resource consumption (`app/api/install/claim/route.ts`, `lib/jobs/scheduled.ts`, `lib/security/rate-limit.ts`) | Confirmed | Added per-user Postgres install-claim failure throttle (no global lockout DoS) + per-IP bounded throttle; added 90-day schedule horizon, transactional `FOR UPDATE` 50/conv & 250/workspace pending caps, destination policy, and send-time `send_messages` recheck | Behavioural DB + concurrency tests (rotating `X-Forwarded-For`, non-lockout founder claim, concurrent cap race, revocation & delivery) | Multi-replica installs should also rate-limit at edge proxy |
| 7 | Medium | Business logic bypass (`lib/campaigns/sender.ts`, `lib/campaigns/service.ts`, `app/api/campaigns/[id]/route.ts`) | Confirmed | Transactional `FOR UPDATE` recipient import with in-tx duplicate checksum check, latest-importer separation of duties (preserving solo-operator self-approval), clearing test-send state on approval/invalidation, post-approval timestamp ordering (`>= approvedAt`), mid-send kill-switch auto-pause, resume live-gate/manifest drift checks, send-time destination checks | Behavioural DB + concurrency tests (distinct/duplicate import races, full lifecycle, solo self-approval, tampering) | Live Twilio carrier enforcement outside mock tests |
| 8 | Medium | Missing rate limiting (`lib/voice/preflight.ts`, `lib/campaigns/service.ts`, `lib/security/rate-limit.ts`) | Confirmed | Added Postgres advisory-locked limits (`assertPreflightRateLimit`, `assertCampaignImportRateLimit`, `assertCampaignCreateRateLimit`), tightened `assertCampaignSendLimit` burst caps (`120/min`, `1000/hr`, `120/campaign/min`), bounded in-memory limits using `extractClientIp` | Behavioural concurrency tests (`Promise.all` / `Promise.allSettled` exact admission counts) | In-memory auth/webhook buckets are per-instance |
| 9 | Low | Sensitive exposure (`public/sw.js`) | Confirmed hardening gap | Bumped cache to `obp-shell-v5`, restricted caching to static path allowlist, bypassed `authorization` requests, refused `Set-Cookie` and `Cache-Control: no-store/private`, sanitized `postMessage` URL/UUID and checked `client.url` origin | Behavioural `node:vm` service worker tests (`fetch`, `activate`, `push`) | Physical mobile PWA checks pending |
| 10 | Low | Persisted Git credentials (`.github/workflows/dependency-checks.yml`) | Confirmed | Set `persist-credentials: false` on every `actions/checkout` step | Static config assertion | None |
| 11 | Low | CSRF / GET side effect (`app/api/voicemails/[id]/audio/route.ts`) | Confirmed | Made `GET` read-only (removed auto `markVoicemailListened` mutation), rejected `Sec-Fetch-Site: cross-site` with `403`, added `Cross-Origin-Resource-Policy: same-origin` | Behavioural route handler test | None |
| 12 | Low | Bare `assert` (`scripts/efficiency-concurrency.py`) | Confirmed (dev/benchmark script only) | Replaced bare `assert` statements with explicit `raise RuntimeError(...)` | Static assertion + `python3 -O -m py_compile` | Dev script only; not in production path |
| 13 | Low | Potential SSRF (`public/sw.js`) | False positive (browser-side `fetch`, not SSRF) | Hardened `public/sw.js` same-origin & static path allowlist as defense-in-depth | Behavioural `node:vm` service worker tests | N/A |

## Reconciliation Status

- Re-running the independent security scanner requires pushing the committed `release-1.2.0` revision (e.g., to a review branch/PR) or uploading the verified source archive to the scanner after founder authorization.
- No findings have been suppressed or hidden.
