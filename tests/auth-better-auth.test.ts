import { createHmac } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { authUsers } from "@/db/schema";
import { getBetterAuth, resetBetterAuthForTests } from "@/lib/auth/better-auth-server";
import { getDb } from "@/lib/db";
import { getEnv, resetEnvCache, resolveAuthProvider } from "@/lib/env";

const EMAIL = "operator@newbusiness.example";
const PASSWORD = "correct-horse-battery-staple-42";

async function signInViaHandler(auth: Awaited<ReturnType<typeof getBetterAuth>>): Promise<string> {
  const res = await auth.handler(new Request("http://localhost:3000/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  }));
  expect(res.status).toBe(200);
  const cookies = res.headers.getSetCookie();
  expect(cookies.length).toBeGreaterThan(0);
  return cookies.map((c) => c.split(";")[0]).join("; ");
}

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
  const binary = ((mac[offset] & 0x7f) << 24) | ((mac[offset + 1] & 0xff) << 16) | ((mac[offset + 2] & 0xff) << 8) | (mac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "test-better-auth-secret-0123456789abcdef";
  process.env.APP_ORIGIN = "http://localhost:3000";
  delete process.env.AUTH_PROVIDER;
  resetEnvCache();
  resetBetterAuthForTests();
});

afterEach(() => {
  resetBetterAuthForTests();
});

describe("auth provider resolution", () => {
  it("always resolves to better-auth; the legacy neon value is rejected by the env schema", () => {
    expect(resolveAuthProvider()).toBe("better-auth");
    process.env.AUTH_PROVIDER = "neon";
    resetEnvCache();
    expect(() => getEnv()).toThrow();
    delete process.env.AUTH_PROVIDER;
    resetEnvCache();
    expect(resolveAuthProvider()).toBe("better-auth");
  });
});

describe("self-managed Better Auth", () => {
  it("signs up, signs in, and resolves the session user", async () => {
    const auth = await getBetterAuth();
    const signedUp = await auth.api.signUpEmail({
      body: { email: EMAIL, password: PASSWORD, name: "New Operator" },
    });
    expect(signedUp.user.email).toBe(EMAIL);
    expect(signedUp.user.id).toBeTruthy();

    const db = await getDb();
    const [row] = await db.select().from(authUsers).where(eq(authUsers.id, signedUp.user.id));
    expect(row?.email).toBe(EMAIL);

    const cookie = await signInViaHandler(auth);
    const session = await auth.api.getSession({
      headers: new Headers({ cookie }),
    });
    expect(session?.user.id).toBe(signedUp.user.id);
    expect(session?.user.email).toBe(EMAIL);

    await expect(auth.api.signInEmail({ body: { email: EMAIL, password: "wrong-password" } }))
      .rejects.toBeTruthy();
  });

  it("enrolls TOTP two-factor end to end and then disables it", async () => {
    const auth = await getBetterAuth();
    const cookie = await signInViaHandler(auth);
    const headers = {
      cookie,
      "content-type": "application/json",
    };

    const enableRes = await auth.handler(new Request("http://localhost:3000/api/auth/two-factor/enable", {
      method: "POST",
      headers,
      body: JSON.stringify({ password: PASSWORD }),
    }));
    expect(enableRes.status).toBe(200);
    const enabled = await enableRes.json() as { totpURI?: string; backupCodes?: string[] };
    expect(enabled.totpURI).toContain("otpauth://totp/");
    expect(enabled.backupCodes?.length).toBeGreaterThan(0);

    const secret = new URL(enabled.totpURI as string).searchParams.get("secret");
    expect(secret).toBeTruthy();
    const code = totpNow(secret as string);

    const verifyRes = await auth.handler(new Request("http://localhost:3000/api/auth/two-factor/verify-totp", {
      method: "POST",
      headers,
      body: JSON.stringify({ code }),
    }));
    expect(verifyRes.status).toBe(200);

    const db = await getDb();
    const [row] = await db.select().from(authUsers).where(eq(authUsers.email, EMAIL));
    expect(row?.twoFactorEnabled).toBe(true);

    // With 2FA on, password sign-in only sets the short-lived two-factor
    // cookie. Verify a fresh TOTP code to mint the full session, then disable.
    const pendingCookie = await signInViaHandler(auth);
    const reverifyRes = await auth.handler(new Request("http://localhost:3000/api/auth/two-factor/verify-totp", {
      method: "POST",
      headers: { cookie: pendingCookie, "content-type": "application/json" },
      body: JSON.stringify({ code: totpNow(secret as string) }),
    }));
    expect(reverifyRes.status).toBe(200);
    const freshCookie = reverifyRes.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    expect(freshCookie).toContain("session_token");
    const disableRes = await auth.handler(new Request("http://localhost:3000/api/auth/two-factor/disable", {
      method: "POST",
      headers: { cookie: freshCookie, "content-type": "application/json" },
      body: JSON.stringify({ password: PASSWORD }),
    }));
    expect(disableRes.status).toBe(200);
    const [after] = await db.select().from(authUsers).where(eq(authUsers.email, EMAIL));
    expect(after?.twoFactorEnabled).toBe(false);
  });

  it("exposes passkey registration endpoints for signed-in users", async () => {
    const auth = await getBetterAuth();
    const cookie = await signInViaHandler(auth);
    const res = await auth.handler(new Request("http://localhost:3000/api/auth/passkey/generate-register-options", {
      method: "GET",
      headers: { cookie },
    }));
    // A real ceremony needs a browser authenticator; here we prove the
    // plugin route exists behind session auth (400/options, never 404).
    expect(res.status).not.toBe(404);
    expect([200, 400, 401, 403]).toContain(res.status); // options JSON on 200
  });
});
