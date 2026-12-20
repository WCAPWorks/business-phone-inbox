import { eq } from "drizzle-orm";
import { installationState } from "@/db/schema";
import { hmacSign, hmacVerify } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { declaredEnvironment, isProductionEnvironment } from "@/lib/db/environment-guard";
import type { AppUser } from "@/lib/auth/session";

export const REAUTH_COOKIE_NAME = "obp_reauth";
export const REAUTH_WINDOW_MS = 15 * 60_000;

function signingSecret(): string | null {
  const env = getEnv();
  return env.BETTER_AUTH_SECRET || env.TEST_AUTH_SECRET || null;
}

/**
 * Signs a short-lived reauthentication cookie bound strictly to both the userId
 * AND the active Better Auth sessionId so copying the cookie to another session
 * or using it after logout never succeeds.
 */
export function signReauthCookie(userId: string, sessionId: string, issuedAtMs = Date.now()): string {
  const secret = signingSecret();
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for admin reauthentication.");
  const payload = `${userId}.${sessionId}.${issuedAtMs}`;
  const sig = hmacSign(secret, `reauth:${payload}`);
  return `${payload}.${sig}`;
}

export function verifyReauthCookie(
  value: string | null | undefined,
  userId: string,
  sessionId: string,
): boolean {
  if (!value || !userId || !sessionId) return false;
  const secret = signingSecret();
  if (!secret) return false;
  const lastDot = value.lastIndexOf(".");
  if (lastDot <= 0) return false;
  const payload = value.slice(0, lastDot);
  const sig = value.slice(lastDot + 1);
  if (!hmacVerify(secret, `reauth:${payload}`, sig)) return false;

  const tsDot = payload.lastIndexOf(".");
  if (tsDot <= 0) return false;
  const issuedAt = Number.parseInt(payload.slice(tsDot + 1), 10);
  const userAndSession = payload.slice(0, tsDot);
  const sepDot = userAndSession.lastIndexOf(".");
  if (sepDot <= 0) return false;
  const cookieUserId = userAndSession.slice(0, sepDot);
  const cookieSessionId = userAndSession.slice(sepDot + 1);

  if (cookieUserId !== userId || cookieSessionId !== sessionId || !Number.isFinite(issuedAt)) {
    return false;
  }
  const age = Date.now() - issuedAt;
  return age >= -60_000 && age <= REAUTH_WINDOW_MS;
}

function readCookieFromRequest(request: Request, name: string): string | null {
  const raw = request.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function reauthSetCookieHeader(userId: string, sessionId: string): string {
  const env = getEnv();
  const secure = env.NODE_ENV === "production" || env.APP_ORIGIN.startsWith("https://");
  const value = encodeURIComponent(signReauthCookie(userId, sessionId));
  const maxAge = Math.floor(REAUTH_WINDOW_MS / 1000);
  return `${REAUTH_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function reauthClearCookieHeader(): string {
  const env = getEnv();
  const secure = env.NODE_ENV === "production" || env.APP_ORIGIN.startsWith("https://");
  return `${REAUTH_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

/**
 * Ensures the signed-in administrator completed a fresh authentication
 * (password, passkey, or password + MFA) bound to their current active session
 * within the last 15 minutes before changing sensitive Twilio credentials or routing.
 */
export async function requireRecentAdminAuth(request: Request, user: AppUser): Promise<void> {
  const env = getEnv();

  // 1. Non-production automated test shortcut (never enabled in production).
  if (
    env.NODE_ENV !== "production" &&
    !isProductionEnvironment(declaredEnvironment()) &&
    env.TEST_AUTH_SECRET &&
    request.headers.get("x-test-reauth") === "1" &&
    request.headers.get("x-test-auth-secret") === env.TEST_AUTH_SECRET
  ) {
    return;
  }

  // 2. Always verify the live Better Auth session first (fails closed on logout / revoked session).
  let activeSessionId: string | null = null;
  let sessionCreatedAtMs = 0;
  if (env.BETTER_AUTH_SECRET) {
    try {
      const { getBetterAuth } = await import("@/lib/auth/better-auth-server");
      const auth = await getBetterAuth();
      const baSession = await auth.api.getSession({ headers: request.headers });
      if (baSession?.session?.id && baSession.user?.id === user.id) {
        activeSessionId = baSession.session.id;
        sessionCreatedAtMs = baSession.session.createdAt
          ? new Date(baSession.session.createdAt).getTime()
          : 0;
      }
    } catch {
      // Fail closed to 428 below.
    }
  }

  if (!activeSessionId) {
    throw Object.assign(
      new Error("Please confirm your identity before changing sensitive phone settings."),
      { status: 428, code: "REAUTH_REQUIRED" },
    );
  }

  // 3. Check explicit signed reauth cookie bound to BOTH user.id and activeSessionId.
  const reauthCookie = readCookieFromRequest(request, REAUTH_COOKIE_NAME);
  if (verifyReauthCookie(reauthCookie, user.id, activeSessionId)) return;

  // 4. Fresh Better Auth session (created within the last 15 minutes, e.g. fresh sign-in or passkey auth).
  if (sessionCreatedAtMs > 0 && Date.now() - sessionCreatedAtMs <= REAUTH_WINDOW_MS) {
    return;
  }

  // 5. Allow immediately after claiming the installation (first 15 min) while active session exists.
  try {
    const db = await getDb();
    const [install] = await db
      .select({ initializedAt: installationState.initializedAt, initializedByUserId: installationState.initializedByUserId })
      .from(installationState)
      .where(eq(installationState.id, 1))
      .limit(1);
    if (
      install?.initializedByUserId === user.id &&
      install.initializedAt &&
      Date.now() - install.initializedAt.getTime() <= REAUTH_WINDOW_MS
    ) {
      return;
    }
  } catch {
    // Fall through to 428.
  }

  throw Object.assign(
    new Error("Please confirm your identity before changing sensitive phone settings."),
    { status: 428, code: "REAUTH_REQUIRED" },
  );
}
