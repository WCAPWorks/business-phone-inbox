# Engineering Notes — Business Phone Inbox v1.2.0

## Official Provider References (December 2026)

### Twilio
- **API Keys (Standard vs Restricted):** Restricted keys provide least-privilege REST scopes (e.g. Phone Numbers update) but **cannot** mint client-side Access Tokens for the Twilio Voice SDK. Outbound/inbound browser calling therefore requires a **Standard API Key**.
  - Ref: Twilio API Keys & Voice Access Tokens documentation (`twilio.com/docs/iam/api-keys`, `twilio.com/docs/iam/access-tokens`).
- **Webhook Signature Validation:** By default Twilio signs incoming webhooks (`X-Twilio-Signature`) using the Account **Auth Token** (HMAC-SHA1). Standard API Keys cannot validate legacy Auth-Token-signed webhooks. Dedicated Shared Signing Keys are available via the Webhooks Configuration API for operators who want separate signing secrets.
  - Ref: Twilio Security — Webhook Validation (`twilio.com/docs/usage/webhooks/webhooks-security`).
- **Account Resource (`type` / `status`):** `status` distinguishes `active`, `suspended`, and `closed`; `type` distinguishes `Trial` vs `Full`.
- **IncomingPhoneNumber Resource:** `voiceApplicationSid` overrides `voiceUrl`/`voiceMethod`; `trunkSid` overrides both; `smsApplicationSid` overrides `smsUrl`/`smsMethod`. Our provisioning module checks all of these before modifying any field and refuses unacknowledged external conflicts.
  - Ref: Twilio IncomingPhoneNumber REST resource (`twilio.com/docs/phone-numbers/api/incomingphonenumber-resource`).

### Railway
- **Template Variables & Secrets:** `${{secret(64, "abcdef0123456789")}}` generates persistent environment-scoped secrets preserved across redeployments.
- **Service References:** `${{app.OBP_CREDENTIALS_KEY}}`, `${{app.BETTER_AUTH_SECRET}}`, `${{app.APP_ORIGIN}}`, and `${{RAILWAY_PUBLIC_DOMAIN}}` keep app and worker synchronized without manual duplication.
  - Ref: Railway Variables & Template Reference (`docs.railway.com/reference/variables`).

## Root Cause Analysis: Workspace Accent Defect (v1.1.x)

Five compounding defects caused the workspace colour to appear in Settings while failing to propagate cleanly or flashing back to green:
1. **CSS Custom Property Resolution Scope:** `--brand`, `--brand-pressed`, and `--brand-soft` were computed only on `:root`. Setting `--brand-accent` on a child `<div style={accentStyle}>` in `WorkspaceLayout` did not recompute the derived variables.
2. **Hardcoded Outgoing Bubble Colour:** `--outgoing-bubble` was hardcoded to `#0e7c5b` (light) / `#2ba87a` (dark) instead of referencing `var(--brand)`.
3. **Destructive Unmount Cleanup:** `AccentPicker` directly mutated `document.documentElement.style.setProperty("--brand-accent", value)` and removed/reverted it in its unmount cleanup, causing temporary reversion on navigation.
4. **Missing Shared Layout State:** Saving in `WorkspaceSettingsForm` updated only local component state rather than a layout-level theme provider or triggering `router.refresh()`.
5. **Race Conditions & Missing Cross-Session Sync:** No sequence guards prevented stale fetches from overwriting newer selections, and no timestamped BroadcastChannel/session-poll sync kept tabs/sessions reconciled.

**Fix:** `WorkspaceThemeProvider` + `[data-workspace-shell]` CSS scoping + `--outgoing-bubble: var(--brand)` + separated draft/preview/persisted state + monotonic sequence guards + `BroadcastChannel` + timestamp-checked `useVisibilityPoll`.

## Performance & Experience Improvements

- **Eliminated full-tree remounts:** Removed `key={pathname}` from `WorkspaceMain` and fixed the `lg:pl-[88px]` → `lg:pl-[96px]` overlap against `WorkspaceRail`.
- **Eliminated SSR DB waterfalls:** Parallelized independent queries on `/w/[slug]/inbox` and `/w/[slug]/c/[id]` via `Promise.all(...)` and added `conversation_reads_user_conv_read_idx` + `conversations_business_status_idx`.
- **Eliminated duplicate mount API requests:** Added `{ immediate?: boolean }` to `useVisibilityPoll` and defaulted SSR-hydrated Inbox/Thread/Theme views to `false` (still instant on focus/visibility/push/online).
- **Zero-flash optimistic sends:** `POST /api/messages/send` now returns the persisted `MessageDto` so `ThreadView` transitions directly from `"Sending…"` to confirmed status without disappearing or requiring an extra round-trip.
- **Scroll & composer smoothness:** Added rAF-throttled `onScroll` with ref deduplication, `"Load earlier messages"` with `scrollHeight` delta anchoring, debounced `sessionStorage` draft writes (`250ms`), memoized `estimateSegments`, and rAF-throttled `useKeyboardOffset`.
- **BottomSheet fix:** Fixed the second-close exit animation bug and added compositor-only swipe-down-to-dismiss honoring `prefers-reduced-motion`.
- **Voice SDK lazy loading:** Confirmed all three voice hooks dynamically import `@twilio/voice-sdk` on demand.
- **Plain-English error translation:** Centralized `lib/errors/plain-english.ts` and `components/ui/error-notice.tsx` lead with everyday explanations and keep technical codes collapsed inside `<details>`.
