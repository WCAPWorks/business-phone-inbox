import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { authAccounts, authPasskeys, authTwoFactors, authUsers } from "@/db/schema";
import { withUserJson } from "@/lib/api/guard";
import { getBetterAuth } from "@/lib/auth/better-auth-server";
import { getDb } from "@/lib/db";
import { reauthSetCookieHeader } from "@/lib/security/admin-reauth";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const FRESH_PASSKEY_WINDOW_MS = 2 * 60_000;

const schema = z.object({
  method: z.enum(["password", "passkey", "totp"]).default("password"),
  password: z.string().min(1).max(256).optional(),
  totpCode: z.string().trim().min(4).max(16).optional(),
  backupCode: z.string().trim().min(4).max(64).optional(),
});

const reauthBuckets = new Map<string, { count: number; resetAt: number }>();

function checkReauthLimit(userId: string): boolean {
  const now = Date.now();
  const bucket = reauthBuckets.get(userId);
  if (!bucket || bucket.resetAt <= now) {
    reauthBuckets.set(userId, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= 8;
}

async function getUserAuthCapabilities(userId: string) {
  const db = await getDb();
  const [passwordRows, passkeyRows, userRows, twoFactorRows] = await Promise.all([
    db
      .select({ id: authAccounts.id })
      .from(authAccounts)
      .where(and(eq(authAccounts.userId, userId), eq(authAccounts.providerId, "credential"), isNotNull(authAccounts.password)))
      .limit(1),
    db
      .select({ id: authPasskeys.id })
      .from(authPasskeys)
      .where(eq(authPasskeys.userId, userId))
      .limit(1),
    db
      .select({ twoFactorEnabled: authUsers.twoFactorEnabled })
      .from(authUsers)
      .where(eq(authUsers.id, userId))
      .limit(1),
    db
      .select({ verified: authTwoFactors.verified })
      .from(authTwoFactors)
      .where(eq(authTwoFactors.userId, userId))
      .limit(1),
  ]);
  const hasPassword = passwordRows.length > 0;
  const hasPasskey = passkeyRows.length > 0;
  const twoFactorEnabled = Boolean(userRows[0]?.twoFactorEnabled && twoFactorRows[0]?.verified !== false);
  return { hasPassword, hasPasskey, twoFactorEnabled };
}

/**
 * Returns which reauthentication methods the signed-in administrator can use
 * (password, passkey, and/or two-factor authenticator code).
 */
export async function GET(request: Request) {
  return withUserJson(request, async (user) => {
    const caps = await getUserAuthCapabilities(user.id);
    return noStoreJson(caps);
  });
}

/**
 * Verifies the signed-in administrator via Better Auth (password + MFA when
 * enabled, fresh passkey assertion, or TOTP/backup code for passkey-only MFA
 * admins) and issues a 15-minute HttpOnly cookie bound strictly to userId + sessionId.
 */
export async function POST(request: Request) {
  return withUserJson(request, async (user) => {
    if (!checkReauthLimit(user.id)) {
      return noStoreJson(
        { error: "Too many confirmation attempts. Wait a minute and try again.", code: "RATE_LIMIT" },
        429,
      );
    }

    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Please complete the confirmation step to continue.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Check your confirmation details and try again.", code: "BAD_REQUEST" }, 400);
    }

    const auth = await getBetterAuth();
    const baSession = await auth.api.getSession({ headers: request.headers });
    if (!baSession?.session?.id || baSession.user?.id !== user.id) {
      return noStoreJson(
        { error: "Your sign-in session has expired. Sign back in and try again.", code: "UNAUTHENTICATED" },
        401,
      );
    }
    const sessionId = baSession.session.id;
    const sessionCreatedAtMs = baSession.session.createdAt
      ? new Date(baSession.session.createdAt).getTime()
      : 0;

    const caps = await getUserAuthCapabilities(user.id);
    const { method, password, totpCode, backupCode } = parsed.data;

    if (method === "passkey") {
      if (!caps.hasPasskey) {
        return noStoreJson(
          { error: "No passkey is set up on this account yet.", code: "PASSKEY_NOT_CONFIGURED" },
          400,
        );
      }
      if (!sessionCreatedAtMs || Date.now() - sessionCreatedAtMs > FRESH_PASSKEY_WINDOW_MS) {
        return noStoreJson(
          { error: "Please confirm with your passkey again to unlock sensitive phone settings.", code: "PASSKEY_STALE" },
          401,
        );
      }
    } else if (method === "totp") {
      if (caps.hasPassword || !caps.twoFactorEnabled) {
        return noStoreJson(
          { error: "Use your password or passkey to confirm your identity.", code: "BAD_METHOD" },
          400,
        );
      }
      const verified = await verifyMfa(auth, request.headers, totpCode, backupCode);
      if (!verified.ok) return verified.response;
    } else {
      if (!password) {
        return noStoreJson({ error: "Enter your password to continue.", code: "BAD_REQUEST" }, 400);
      }
      try {
        await auth.api.verifyPassword({
          headers: request.headers,
          body: { password },
        });
      } catch {
        return noStoreJson(
          { error: "That password didn't match your account. Try again.", code: "INVALID_PASSWORD" },
          401,
        );
      }
      if (caps.twoFactorEnabled) {
        if (!totpCode && !backupCode) {
          return noStoreJson(
            {
              error: "Enter your 6-digit authenticator code (or a backup code) to finish confirming.",
              code: "MFA_REQUIRED",
            },
            400,
          );
        }
        const verified = await verifyMfa(auth, request.headers, totpCode, backupCode);
        if (!verified.ok) return verified.response;
      }
    }

    const response = noStoreJson({ ok: true, expiresInSeconds: 900 });
    response.headers.set("Set-Cookie", reauthSetCookieHeader(user.id, sessionId));
    return response;
  });
}

async function verifyMfa(
  auth: Awaited<ReturnType<typeof getBetterAuth>>,
  headers: Headers,
  totpCode?: string,
  backupCode?: string,
): Promise<{ ok: true } | { ok: false; response: Response }> {
  if (totpCode) {
    try {
      await auth.api.verifyTOTP({
        headers,
        body: { code: totpCode.replace(/\s+/g, "") },
      });
      return { ok: true };
    } catch {
      return {
        ok: false,
        response: noStoreJson(
          { error: "That authenticator code didn't match. Check your app and try again.", code: "INVALID_MFA_CODE" },
          401,
        ),
      };
    }
  }
  if (backupCode) {
    try {
      await auth.api.verifyBackupCode({
        headers,
        body: { code: backupCode.trim() },
      });
      return { ok: true };
    } catch {
      return {
        ok: false,
        response: noStoreJson(
          { error: "That backup code wasn't accepted. Try another code.", code: "INVALID_BACKUP_CODE" },
          401,
        ),
      };
    }
  }
  return {
    ok: false,
    response: noStoreJson(
      { error: "Enter your 6-digit authenticator code or a backup code.", code: "MFA_REQUIRED" },
      400,
    ),
  };
}
