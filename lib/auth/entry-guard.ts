import { isAllowlistedEmail } from "@/lib/env";

// Auth entry points that mint or consume a credential for an email address.
// Every path here must only serve allowlisted team emails; anything else gets
// a 403 before the request reaches the Neon Auth service.
const GUARDED_AUTH_ENTRY_PATHS = new Set([
  "sign-in/magic-link",
  "sign-in/email",
  "sign-up/email",
  "email-otp/send-verification-otp",
  "sign-in/email-otp",
  // Mints a password-reset credential to the address in the body.
  "forget-password",
]);

export function isGuardedAuthEntryPath(path: string) {
  return GUARDED_AUTH_ENTRY_PATHS.has(path);
}

export function isAllowedAuthEntryEmail(email: unknown) {
  return typeof email === "string" && isAllowlistedEmail(email);
}

export type AuthEntryVerdict = { allowed: true } | { allowed: false };

// Pure decision behind the /api/auth route guard: unguarded paths pass
// through, guarded paths require an allowlisted email in the JSON body.
export function guardAuthEntry(path: string, body: unknown): AuthEntryVerdict {
  if (!isGuardedAuthEntryPath(path)) return { allowed: true };
  const email =
    typeof body === "object" && body !== null && "email" in body ? (body as { email: unknown }).email : "";
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  return isAllowedAuthEntryEmail(normalized) ? { allowed: true } : { allowed: false };
}
