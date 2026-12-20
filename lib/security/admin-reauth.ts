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

export function signReauthCookie(userId: string, issuedAtMs = Date.now()): string {
  const secret = signingSecret();
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for admin reauthentication.");
  const payload = `${userId}.${issuedAtMs}`;
  const sig = hmacSign(secret, `reauth:${payload}`);
  return `${payload}.${sig}`;
}

export function verifyReauthCookie(value: string | null | undefined, userId: string): boolean {
  if (!value) return false;
  const secret = signingSecret();
  if (!secret) return false;
  const lastDot = value.lastIndexOf(".");
  if (lastDot <= 0) return false;
  const payload = value.slice(0, lastDot);
  const sig = value.slice(lastDot + 1);
  if (!hmacVerify(secret, `reauth:${payload}`, sig)) return false;
  const payloadDot = payload.lastIndexOf(".");
  if (payloadDot <= 0) return false;
  const cookieUserId = payload.slice(0, payloadDot);
  const issuedAt = Number.parseInt(payload.slice(payloadDot + 1), 10);
  if (cookieUserId !== userId || !Number.isFinite(issuedAt)) return false;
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

export function reauthSetCookieHeader(userId: string): string {
  const env = getEnv();
  const secure = env.NODE_ENV === "production" || env.APP_ORIGIN.startsWith("https://");
  const value = encodeURIComponent(signReauthCookie(userId));
  const maxAge = Math.floor(REAUTH_WINDOW_MS / 1000);
  return `${REAUTH_COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

/**
 * Ensures the administrator performed a fresh authentication within the last
 * 15 minutes before modifying sensitive Twilio credentials or routing.
 */
export async function requireRecentAdminAuth(request: Request, user: AppUser): Promise<void> {
  const env = getEnv();

  // 1. Check explicit signed reauth cookie.
  const reauthCookie = readCookieFromRequest(request, REAUTH_COOKIE_NAME);
  if (verifyReauthCookie(reauthCookie, user.id)) return;

  // 2. Non-production automated test shortcut (never enabled in production).
  if (
    env.NODE_ENV !== "production" &&
    !isProductionEnvironment(declaredEnvironment()) &&
    env.TEST_AUTH_SECRET &&
    request.headers.get("x-test-reauth") === "1" &&
    request.headers.get("x-test-auth-secret") === env.TEST_AUTH_SECRET
  ) {
    return;
  }

  // 3. Allow immediately after claiming the installation (first 15 min) so
  //    beginners aren't asked for their password right after creating it.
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
    // Fall through to Better Auth session check / 428.
  }

  // 4. Fresh Better Auth session (created within the last 15 minutes).
  if (env.BETTER_AUTH_SECRET) {
    try {
      const { getBetterAuth } = await import("@/lib/auth/better-auth-server");
      const auth = await getBetterAuth();
      const session = await auth.api.getSession({ headers: request.headers });
      const createdAt = session?.session?.createdAt ? new Date(session.session.createdAt).getTime() : 0;
      if (createdAt > 0 && Date.now() - createdAt <= REAUTH_WINDOW_MS) {
        return;
      }
    } catch {
      // Fail closed to 428 below.
    }
  }

  throw Object.assign(
    new Error("Please confirm your password before changing sensitive phone settings."),
    { status: 428, code: "REAUTH_REQUIRED" },
  );
}
