import { z } from "zod";
import { withUserJson } from "@/lib/api/guard";
import { getBetterAuth } from "@/lib/auth/better-auth-server";
import { reauthSetCookieHeader } from "@/lib/security/admin-reauth";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const schema = z.object({
  password: z.string().min(1).max(256),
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

/**
 * Verifies the signed-in administrator's password via Better Auth and issues
 * a short-lived (15 min) signed HttpOnly cookie allowing sensitive Twilio
 * credential and routing changes.
 */
export async function POST(request: Request) {
  return withUserJson(request, async (user) => {
    if (!checkReauthLimit(user.id)) {
      return noStoreJson(
        { error: "Too many password attempts. Wait a minute and try again.", code: "RATE_LIMIT" },
        429,
      );
    }
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Enter your password to continue.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Enter your password to continue.", code: "BAD_REQUEST" }, 400);
    }

    try {
      const auth = await getBetterAuth();
      await auth.api.verifyPassword({
        headers: request.headers,
        body: { password: parsed.data.password },
      });
    } catch {
      return noStoreJson(
        { error: "That password didn't match your account. Try again.", code: "INVALID_PASSWORD" },
        401,
      );
    }

    const response = noStoreJson({ ok: true, expiresInSeconds: 900 });
    response.headers.set("Set-Cookie", reauthSetCookieHeader(user.id));
    return response;
  });
}
