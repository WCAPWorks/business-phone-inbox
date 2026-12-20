import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authAccounts, authPasskeys, authSessions, authTwoFactors, authUsers, businessMemberships, businesses } from "@/db/schema";

const mockUserRef = { current: null as null | { id: string; email: string; name: string; emailVerified: boolean } };
vi.mock("@/lib/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/session")>();
  return {
    ...actual,
    requireAllowlistedUser: async () => {
      if (!mockUserRef.current) throw Object.assign(new Error("Unauthorized"), { status: 401, code: "UNAUTHENTICATED" });
      return mockUserRef.current;
    },
  };
});
import { POST as reauthPost, GET as reauthGet } from "@/app/api/auth/reauthenticate/route";
import { POST as authRoutePost } from "@/app/api/auth/[...path]/route";
import { PUT as telecomConfigPut } from "@/app/api/business/telecom/config/route";
import { getBetterAuth, resetBetterAuthForTests } from "@/lib/auth/better-auth-server";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import {
  REAUTH_WINDOW_MS,
  reauthClearCookieHeader,
  signReauthCookie,
  verifyReauthCookie,
} from "@/lib/security/admin-reauth";

const PASSWORD = "StrongAdminPassword2026!";

function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = input.toUpperCase().replace(/=+$/, "").replace(/\s/g, "");
  const bits: number[] = [];
  for (const ch of clean) {
    const value = alphabet.indexOf(ch);
    if (value < 0) continue;
    for (let i = 4; i >= 0; i--) bits.push((value >> i) & 1);
  }
  const bytes = Buffer.alloc(Math.floor(bits.length / 8));
  bits.forEach((bit, idx) => {
    if (bit) bytes[Math.floor(idx / 8)] |= 1 << (7 - (idx % 8));
  });
  return bytes;
}

function totpNow(secretBase32: string): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", key).update(counterBuf).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary =
    ((mac[offset] & 0x7f) << 24) |
    ((mac[offset + 1] & 0xff) << 16) |
    ((mac[offset + 2] & 0xff) << 8) |
    (mac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

function cookiePair(setCookies: string[]): string {
  return setCookies.map((c) => c.split(";")[0]).join("; ");
}

describe("admin reauthentication (password, passkey, MFA, session binding, logout, RBAC)", () => {
  beforeEach(() => {
    process.env.BETTER_AUTH_SECRET = "test-reauth-secret-0123456789abcdef0123456789";
    process.env.APP_ORIGIN = "http://localhost:3000";
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.ALLOWED_USER_EMAILS = "";
    delete process.env.TEST_AUTH_SECRET;
    resetEnvCache();
    resetBetterAuthForTests();
  });

  afterEach(() => {
    mockUserRef.current = null;
    process.env.ALLOWED_USER_EMAILS = "alex@example.test,sam@example.test";
    resetEnvCache();
    resetBetterAuthForTests();
  });

  it("binds obp_reauth cookie strictly to userId + sessionId and expires after 15 minutes", () => {
    const token = signReauthCookie("user-a", "session-1", Date.now());
    expect(verifyReauthCookie(token, "user-a", "session-1")).toBe(true);
    expect(verifyReauthCookie(token, "user-a", "session-2")).toBe(false);
    expect(verifyReauthCookie(token, "user-b", "session-1")).toBe(false);

    const expired = signReauthCookie("user-a", "session-1", Date.now() - REAUTH_WINDOW_MS - 1_000);
    expect(verifyReauthCookie(expired, "user-a", "session-1")).toBe(false);

    expect(reauthClearCookieHeader()).toContain("Max-Age=0");
  });

  it("requires password + MFA when 2FA is enabled, clears obp_reauth on sign-out, and blocks demoted members", async () => {
    const auth = await getBetterAuth();
    const db = await getDb();
    const email = `mfa-admin-${newId().slice(0, 8)}@example.test`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "MFA Admin" },
    });
    mockUserRef.current = { id: signUp.user.id, email, name: "MFA Admin", emailVerified: false };
    const signInRes = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email, password: PASSWORD }),
      }),
    );
    expect(signInRes.status).toBe(200);
    const sessionCookie = cookiePair(signInRes.headers.getSetCookie());

    // Create workspace where user is owner.
    const bizId = newId();
    const slug = `reauth-${bizId.slice(0, 6)}`;
    const now = new Date();
    await db.insert(businesses).values({ id: bizId, name: "Reauth Clinic", slug, timeZone: "America/Halifax", createdAt: now, updatedAt: now });
    await db.insert(businessMemberships).values({
      id: newId(),
      businessId: bizId,
      userId: signUp.user.id,
      role: "owner",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });

    // Enable 2FA for this admin.
    const enableRes = await auth.api.enableTwoFactor({
      headers: new Headers({ cookie: sessionCookie }),
      body: { password: PASSWORD },
    });
    const totpUri = "totpURI" in enableRes ? enableRes.totpURI : "";
    const secret = new URL(totpUri).searchParams.get("secret") ?? "";
    expect(secret).toBeTruthy();
    await db.update(authUsers).set({ twoFactorEnabled: true }).where(eq(authUsers.id, signUp.user.id));
    await db.update(authTwoFactors).set({ verified: true }).where(eq(authTwoFactors.userId, signUp.user.id));

    // Capabilities endpoint reports password + 2FA enabled.
    const capsRes = await reauthGet(
      new Request("http://localhost:3000/api/auth/reauthenticate", {
        headers: { cookie: sessionCookie },
      }),
    );
    expect(await capsRes.json()).toEqual({ hasPassword: true, hasPasskey: false, twoFactorEnabled: true });

    // Password alone is rejected with 400 MFA_REQUIRED.
    const noMfaRes = await reauthPost(
      new Request("http://localhost:3000/api/auth/reauthenticate", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000", cookie: sessionCookie },
        body: JSON.stringify({ method: "password", password: PASSWORD }),
      }),
    );
    expect(noMfaRes.status).toBe(400);
    expect((await noMfaRes.json()).code).toBe("MFA_REQUIRED");

    // Password + valid TOTP succeeds and issues session-bound obp_reauth cookie.
    const mfaOkRes = await reauthPost(
      new Request("http://localhost:3000/api/auth/reauthenticate", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000", cookie: sessionCookie },
        body: JSON.stringify({ method: "password", password: PASSWORD, totpCode: totpNow(secret) }),
      }),
    );
    expect(mfaOkRes.status).toBe(200);
    const reauthSetCookie = mfaOkRes.headers.getSetCookie().find((c) => c.startsWith("obp_reauth=")) ?? "";
    expect(reauthSetCookie).toContain("HttpOnly");
    const combinedCookie = `${sessionCookie}; ${reauthSetCookie.split(";")[0]}`;

    // Demoting admin -> member immediately blocks telecom config route even with valid obp_reauth cookie.
    await db
      .update(businessMemberships)
      .set({ role: "member" })
      .where(eq(businessMemberships.userId, signUp.user.id));
    const demotedRes = await telecomConfigPut(
      new Request(`http://localhost:3000/api/business/telecom/config?business=${slug}`, {
        method: "PUT",
        headers: { "content-type": "application/json", origin: "http://localhost:3000", cookie: combinedCookie },
        body: JSON.stringify({ accountSid: "AC" + "0".repeat(32), authToken: "tok_1234567890" }),
      }),
    );
    expect(demotedRes.status).toBe(403);

    // Sign-out clears obp_reauth cookie via Max-Age=0.
    const signOutRes = await authRoutePost(
      new Request("http://localhost:3000/api/auth/sign-out", {
        method: "POST",
        headers: { origin: "http://localhost:3000", cookie: combinedCookie },
      }),
      { params: Promise.resolve({ path: ["sign-out"] }) },
    );
    const cleared = signOutRes.headers.getSetCookie().find((c) => c.startsWith("obp_reauth=")) ?? "";
    expect(cleared).toContain("Max-Age=0");
  });

  it("allows passkey-only administrators (no password account row) to confirm with a fresh passkey session", async () => {
    const auth = await getBetterAuth();
    const db = await getDb();
    const email = `passkey-admin-${newId().slice(0, 8)}@example.test`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "Passkey Only" },
    });
    mockUserRef.current = { id: signUp.user.id, email, name: "Passkey Only", emailVerified: false };
    const signInRes = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000" },
        body: JSON.stringify({ email, password: PASSWORD }),
      }),
    );
    const sessionCookie = cookiePair(signInRes.headers.getSetCookie());

    // Simulate passkey-only admin: remove password credential row, attach passkey row.
    await db.delete(authAccounts).where(eq(authAccounts.userId, signUp.user.id));
    await db.insert(authPasskeys).values({
      id: newId(),
      name: "Touch ID",
      publicKey: "fake-pub-key",
      userId: signUp.user.id,
      credentialID: `cred-${newId()}`,
      counter: 1,
      deviceType: "singleDevice",
      backedUp: true,
      createdAt: new Date(),
    });

    const capsRes = await reauthGet(
      new Request("http://localhost:3000/api/auth/reauthenticate", {
        headers: { cookie: sessionCookie },
      }),
    );
    expect(await capsRes.json()).toEqual({ hasPassword: false, hasPasskey: true, twoFactorEnabled: false });

    // Fresh session (just created) passes method: "passkey".
    const okRes = await reauthPost(
      new Request("http://localhost:3000/api/auth/reauthenticate", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000", cookie: sessionCookie },
        body: JSON.stringify({ method: "passkey" }),
      }),
    );
    expect(okRes.status).toBe(200);

    // Aging the session past 2 min forces a fresh passkey assertion.
    await db
      .update(authSessions)
      .set({ createdAt: new Date(Date.now() - 5 * 60_000) })
      .where(eq(authSessions.userId, signUp.user.id));
    const staleRes = await reauthPost(
      new Request("http://localhost:3000/api/auth/reauthenticate", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:3000", cookie: sessionCookie },
        body: JSON.stringify({ method: "passkey" }),
      }),
    );
    expect(staleRes.status).toBe(401);
    expect((await staleRes.json()).code).toBe("PASSKEY_STALE");
  });
});
