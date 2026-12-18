import { describe, expect, it } from "vitest";
import { guardAuthEntry, isAllowedAuthEntryEmail, isGuardedAuthEntryPath } from "@/lib/auth/entry-guard";

const GUARDED = [
  "sign-in/magic-link",
  "sign-in/email",
  "sign-up/email",
  "email-otp/send-verification-otp",
  "sign-in/email-otp",
  "forget-password",
];

describe("auth entry guard", () => {
  it("guards every credential entry point", () => {
    for (const path of GUARDED) {
      expect(isGuardedAuthEntryPath(path)).toBe(true);
    }
  });

  it("leaves session reads and link verification unguarded", () => {
    for (const path of ["get-session", "magic-link/verify", "sign-out", "token"]) {
      expect(isGuardedAuthEntryPath(path)).toBe(false);
    }
  });

  it("allows only allowlisted emails onto guarded paths", () => {
    expect(isAllowedAuthEntryEmail("alex@example.test")).toBe(true);
    expect(isAllowedAuthEntryEmail("stranger@example.com")).toBe(false);
    expect(isAllowedAuthEntryEmail("")).toBe(false);
    expect(isAllowedAuthEntryEmail(undefined)).toBe(false);
    expect(isAllowedAuthEntryEmail(null)).toBe(false);
    expect(isAllowedAuthEntryEmail(42)).toBe(false);
  });

  it("blocks guarded entries from strangers and malformed bodies", () => {
    for (const path of GUARDED) {
      expect(guardAuthEntry(path, { email: "stranger@example.com" })).toEqual({ allowed: false });
      expect(guardAuthEntry(path, {})).toEqual({ allowed: false });
      expect(guardAuthEntry(path, null)).toEqual({ allowed: false });
      expect(guardAuthEntry(path, { email: 42 })).toEqual({ allowed: false });
    }
  });

  it("passes guarded entries with allowlisted emails", () => {
    for (const path of GUARDED) {
      expect(guardAuthEntry(path, { email: "alex@example.test" })).toEqual({ allowed: true });
      expect(guardAuthEntry(path, { email: "  Sam@EXAMPLE.test " })).toEqual({ allowed: true });
    }
  });

  it("passes unguarded paths regardless of body", () => {
    expect(guardAuthEntry("get-session", null)).toEqual({ allowed: true });
    expect(guardAuthEntry("sign-out", {})).toEqual({ allowed: true });
    expect(guardAuthEntry("magic-link/verify", { email: "stranger@example.com" })).toEqual({ allowed: true });
  });
});
