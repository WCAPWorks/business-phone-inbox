import { cookies, headers } from "next/headers";
import { TEST_SESSION_COOKIE } from "@/lib/constants";
import { secretsEqual } from "@/lib/crypto";
import { getEnv, isAllowlistedEmail, isAllowlistConfigured } from "@/lib/env";
import { readTestSession, signTestSession } from "@/lib/auth/test-session";
import { declaredEnvironment, isProductionEnvironment } from "@/lib/db/environment-guard";

export { signTestSession, readTestSession };

export type AppUser = {
  id: string;
  email: string;
  name: string;
  /**
   * True/false only when the provider reports email verification
   * (Better Auth). Undefined for test sessions.
   */
  emailVerified?: boolean;
};

export type AppSession = {
  user: AppUser;
};

function testAuthAllowed() {
  const env = getEnv();
  if (env.NODE_ENV === "production") return false;
  if (isProductionEnvironment(declaredEnvironment())) return false;
  return Boolean(env.TEST_AUTH_SECRET);
}

export async function getAppSession(): Promise<AppSession | null> {
  const env = getEnv();
  if (testAuthAllowed() && env.TEST_AUTH_SECRET) {
    const store = await cookies();
    const headerStore = await headers();
    const cookieValue = store.get(TEST_SESSION_COOKIE)?.value;
    const headerEmail = headerStore.get("x-test-user-email");
    const headerSecret = headerStore.get("x-test-auth-secret");
    // Constant-time compare: the secret is the only gate on test sessions.
    // Restrict test identities to the allowlist so a leaked non-prod secret can
    // only mint sessions the allowlist already grants (defense in depth; the
    // allowlist is also enforced downstream by requireAllowlistedUser).
    if (headerEmail && headerSecret && secretsEqual(headerSecret, env.TEST_AUTH_SECRET)) {
      const email = headerEmail.toLowerCase();
      if (isAllowlistedEmail(email, env)) {
        return { user: { id: `test:${email}`, email, name: email.split("@")[0] ?? email } };
      }
    }
    const user = readTestSession(cookieValue, env.TEST_AUTH_SECRET);
    if (user && isAllowlistedEmail(user.email, env)) return { user };
  }
  // Self-managed Better Auth is the public edition's only provider.
  // getBetterAuth throws when BETTER_AUTH_SECRET is missing (fail-closed);
  // in production the env guard refuses to boot without it at all.
  if (!env.BETTER_AUTH_SECRET) return null;
  const { getBetterAuth } = await import("@/lib/auth/better-auth-server");
  const { headers: nextHeaders } = await import("next/headers");
  const betterAuth = await getBetterAuth();
  const session = await betterAuth.api.getSession({ headers: await nextHeaders() });
  const user = session?.user;
  if (!user?.email) return null;
  const email = user.email.toLowerCase();
  // When an email gate is configured it applies to passkey sessions too
  // (passkey sign-in carries no email to pre-check at the route).
  if (isAllowlistConfigured(env) && !isAllowlistedEmail(email, env)) return null;
  return {
    user: {
      id: user.id,
      email,
      name: user.name?.trim() || email.split("@")[0] || email,
      emailVerified: user.emailVerified === true,
    },
  };
}

export async function requireAllowlistedUser(): Promise<AppUser> {
  const session = await getAppSession();
  if (!session) {
    throw Object.assign(new Error("Unauthorized"), { status: 401, code: "UNAUTHENTICATED" });
  }
  if (!isAllowlistedEmail(session.user.email)) {
    throw Object.assign(new Error("Forbidden"), { status: 403, code: "NOT_ALLOWLISTED" });
  }
  return session.user;
}

export function publicPath(pathname: string) {
  return (
    pathname === "/login" ||
    pathname === "/setup" ||
    pathname === "/legal.html" ||
    pathname === "/invite" ||
    pathname === "/api/install/status" ||
    pathname === "/api/install/claim" ||
    pathname === "/mobile/authorize" ||
    pathname.startsWith("/api/mobile/") ||
    pathname === "/api/voice/native/token" ||
    pathname === "/denied" ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js" ||
    pathname === "/favicon.ico" ||
    pathname === "/favicon.png" ||
    pathname === "/favicon.svg" ||
    pathname === "/apple-touch-icon.png" ||
    pathname.startsWith("/icons/") ||
    pathname.startsWith("/api/auth") ||
    pathname === "/api/cron/tick" ||
    pathname.startsWith("/api/twilio") ||
    pathname.startsWith("/_next/")
  );
}
