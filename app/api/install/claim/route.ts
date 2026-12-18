import { NOTICE_VERSION } from "@/lib/notice";
import { z } from "zod";
import { getAppSession } from "@/lib/auth/session";
import { claimInstallation } from "@/lib/install/bootstrap";
import { logWarn } from "@/lib/logging";
import { assertJsonContentType, assertMutationOrigin, noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  noticeVersion: z.literal(NOTICE_VERSION),
  token: z.string().min(8).max(512),
  workspaceName: z.string().min(1).max(80),
  slug: z.string().max(64).optional(),
  phoneE164: z.string().max(32).nullable().optional(),
  timeZone: z.string().max(64).optional(),
  accentColor: z.string().max(16).optional(),
});

/**
 * First-administrator claim. Deliberately does NOT use the allowlist gate:
 * the bootstrap token plus an authenticated session is the authorization,
 * and the claim is single-use. See lib/install/bootstrap.ts.
 */
// Failed-attempt throttle: the install token is the only barrier before
// first claim, and sign-up is open, so guesses must be slowed. In-memory
// per-IP buckets (single-instance installs covered; multi-replica
// deployments should also rate-limit at the edge).
const failureBuckets = new Map<string, { count: number; resetAt: number }>();
const MAX_FAILURES = 5;
const WINDOW_MS = 10 * 60 * 1000;

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip") || "unknown";
}

function claimThrottled(request: Request): boolean {
  const bucket = failureBuckets.get(clientIp(request));
  return Boolean(bucket && bucket.count >= MAX_FAILURES && bucket.resetAt > Date.now());
}

function recordClaimFailure(request: Request) {
  const key = clientIp(request);
  const now = Date.now();
  const bucket = failureBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    failureBuckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
  } else {
    bucket.count += 1;
  }
  if (failureBuckets.size > 1000) {
    for (const [k, v] of failureBuckets) if (v.resetAt <= now) failureBuckets.delete(k);
  }
}

export async function POST(request: Request) {
  try {
    assertMutationOrigin(request);
    assertJsonContentType(request);
    if (claimThrottled(request)) {
      return noStoreJson({ error: "Too many setup attempts. Wait a few minutes and try again.", code: "RATE_LIMITED" }, 429);
    }
    const session = await getAppSession();
    if (!session) return noStoreJson({ error: "Sign in required.", code: "UNAUTHENTICATED" }, 401);
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid setup request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Check the setup details and try again.", code: "BAD_REQUEST" }, 400);
    const result = await claimInstallation({
      token: parsed.data.token,
      user: session.user,
      workspaceName: parsed.data.workspaceName,
      slug: parsed.data.slug,
      phoneE164: parsed.data.phoneE164 ?? null,
      timeZone: parsed.data.timeZone,
      accentColor: parsed.data.accentColor,
    });
    return noStoreJson({ ok: true, slug: result.slug, businessId: result.businessId });
  } catch (error) {
    const status = (error as { status?: number }).status ?? 500;
    if (status === 401) recordClaimFailure(request);
    const code = (error as { code?: string }).code;
    // Never log the submitted token.
    if (status >= 500) logWarn("install.claim_failed", { status, code });
    const message = status < 500 && error instanceof Error ? error.message : "Setup could not be completed.";
    return noStoreJson({ error: message, code }, status);
  }
}
