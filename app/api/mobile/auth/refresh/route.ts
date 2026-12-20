import { z } from "zod";
import { refreshMobileSession } from "@/lib/auth/mobile";
import { noStoreJson } from "@/lib/security/origin";
import { checkBoundedIpRateLimit, extractClientIp } from "@/lib/security/rate-limit";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  if (!checkBoundedIpRateLimit("mobile-refresh", extractClientIp(request), 20, 60_000)) {
    return noStoreJson({ error: "Too many refresh attempts. Wait a minute and try again.", code: "RATE_LIMIT" }, 429);
  }
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return noStoreJson({ error: "JSON required." }, 415);
  const body = z.object({ refreshToken: z.string() }).strict().safeParse(await request.json().catch(() => null));
  if (!body.success) return noStoreJson({ error: "Invalid refresh." }, 400);
  try { return noStoreJson(await refreshMobileSession(body.data.refreshToken)); }
  catch { return noStoreJson({ error: "Session expired." }, 401); }
}
