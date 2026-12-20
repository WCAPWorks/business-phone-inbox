# Authentication

Business Phone Inbox uses **self-managed Better Auth** (`getAppSession()` returns `{user:{id,email,name}}`). Set `BETTER_AUTH_SECRET` (required in production) and optionally `BETTER_AUTH_URL` to your public `https://` origin. Authentication runs locally with no external auth service or provider switch to configure.


## Authentication methods

- **Credentials:** email + password (hashed by the library), account creation in the sign-in UI.
- **Passkeys:** WebAuthn via `@better-auth/passkey`, register in Settings → Security, sign in with the "Sign in with a passkey" button. RP ID derives from your app origin hostname; passkeys require HTTPS (or localhost) and a supported browser/device.
- **MFA:** TOTP two-factor via `twoFactor` plugin, enable in Settings → Security (password-confirmed, setup key + backup codes shown once, verified with a 6-digit code). Every password/passkey path then requires the second factor; backup codes are single-use fallbacks. Covered end-to-end by automated tests (enroll → verify → protected sign-in → disable).
- **Tables:** migration `0013_better_auth.sql` creates `user/session/account/verification/passkey/two_factor`. No hand-rolled cryptography anywhere.
- **Email gate:** when `ALLOWED_USER_EMAILS` is configured, credential sign-ins are checked at the auth route and passkey sessions are checked in `getAppSession()`.

Honest limits: password-reset email flows are not configured (no mail server is required by design, invitations are shareable links, and installers control their own auth deployment); a real passkey ceremony needs a physical authenticator/browser and must be acceptance-tested on your devices.

## Shared controls

- **Bootstrap claim:** first administrator via authenticated session **plus** one-time `OBP_INSTALL_TOKEN` at `/setup` (constant-time compared, never stored, single conditional UPDATE). No master password or backdoor.
- **Invitations:** expiring (1–30 day), single-use, revocable links from Settings → Team; only hashes stored; link-only invites need no transactional email. Revoked/expired links fail closed.
- **Roles:** owner/admin/manager/member permissions enforced server-side (`lib/business/permissions.ts`); the final owner is protected; ownership transfer is explicit.
- **Sessions:** HttpOnly/Secure cookies, Origin + JSON checks on mutations, membership re-verified per request so revocation is immediate.
- **Mobile sessions:** PKCE code exchange with constant-time check (`secretsEqual`), 90-day absolute session lifetime (`MAX_SESSION_MS`), automatic revocation on allowlist removal or password reset, email-keyed auto-claim blocked for unverified Better Auth accounts, and bounded rate limits on mobile authorize/exchange/refresh endpoints.
