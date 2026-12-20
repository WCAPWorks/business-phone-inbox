import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { passkey } from "@better-auth/passkey";
import { eq } from "drizzle-orm";
import { twoFactor } from "better-auth/plugins";
import { authSchema } from "@/db/schema";
import { revokeAllMobileSessions } from "@/lib/auth/mobile";
import { APP_NAME } from "@/lib/constants";
import { getDb } from "@/lib/db";
import { getEnv } from "@/lib/env";

export type BetterAuthInstance = ReturnType<typeof createBetterAuth>;

function isNeonDatabase(): boolean {
  const env = getEnv();
  if (env.DB_DRIVER === "neon") return true;
  if (env.DB_DRIVER === "pg" || env.DB_DRIVER === "pglite") return false;
  return Boolean(env.DATABASE_URL && /neon\.tech/i.test(env.DATABASE_URL));
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url.replace(/\/$/, "");
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname || "localhost";
  } catch {
    return "localhost";
  }
}

/**
 * Self-managed Better Auth with email/password, passkeys, and TOTP
 * two-factor (with backup codes). All cryptography is delegated to the
 * library. Tables come from migration 0013_better_auth.sql.
 */
export function createBetterAuth(db: Awaited<ReturnType<typeof getDb>>) {
  const env = getEnv();
  const baseURL = env.BETTER_AUTH_URL || env.APP_ORIGIN;
  const origin = originOf(baseURL);
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL,
    trustedOrigins: [origin],
    database: drizzleAdapter(db as never, {
      provider: "pg",
      schema: authSchema,
      // Neon HTTP cannot run interactive transactions; other drivers can.
      transaction: !isNeonDatabase(),
    }),
    emailAndPassword: {
      enabled: true,
      // No SMTP is configured by default, so email stays unverified; the
      // app compensates by never granting workspace membership to
      // unverified accounts through email-keyed invite claims.
      requireEmailVerification: false,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      // If an operator later wires a mailer for password resets, every
      // existing session is revoked on reset.
      onPasswordReset: async ({ user }) => {
        try {
          await db.delete(authSchema.session).where(eq(authSchema.session.userId, user.id));
        } catch {
          // Session rows may not exist yet on pre-0013 databases.
        }
        try {
          await revokeAllMobileSessions(user.id);
        } catch {
          // Mobile session table may not exist on older databases.
        }
      },
    },
    // Credential endpoints get tight per-IP limits on top of the library
    // defaults (which only engage in production). In-memory storage is
    // per-instance; single-instance installs are fully covered.
    rateLimit: {
      enabled: true,
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 10 },
        "/two-factor/verify-totp": { window: 60, max: 10 },
        "/two-factor/verify-backup-code": { window: 60, max: 10 },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    plugins: [
      passkey({
        rpID: hostnameOf(baseURL),
        rpName: APP_NAME,
        origin,
      }),
      twoFactor({
        issuer: APP_NAME,
      }),
    ],
  });
}

let instance: BetterAuthInstance | null = null;

export async function getBetterAuth(): Promise<BetterAuthInstance> {
  if (instance) return instance;
  const env = getEnv();
  if (!env.BETTER_AUTH_SECRET) {
    throw new Error("BETTER_AUTH_SECRET is required for the self-managed auth provider.");
  }
  instance = createBetterAuth(await getDb());
  return instance;
}

export function resetBetterAuthForTests() {
  instance = null;
}
