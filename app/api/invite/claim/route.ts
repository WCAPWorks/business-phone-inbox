import { z } from "zod";
import { withUserJson } from "@/lib/api/guard";
import { claimInviteByToken } from "@/lib/business/invites";
import { noStoreJson } from "@/lib/security/origin";
import { checkBoundedIpRateLimit, extractClientIp } from "@/lib/security/rate-limit";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ token: z.string().min(8).max(512) });

export async function POST(request: Request) {
  return withUserJson(request, async (user) => {
    const ip = extractClientIp(request);
    if (
      !checkBoundedIpRateLimit("invite-claim-user", user.id, 10, 10 * 60_000) ||
      !checkBoundedIpRateLimit("invite-claim-ip", ip, 20, 10 * 60_000)
    ) {
      return noStoreJson({ error: "Too many invitation attempts. Wait a few minutes and try again.", code: "RATE_LIMIT" }, 429);
    }
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid invitation.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid invitation.", code: "BAD_REQUEST" }, 400);
    const result = await claimInviteByToken({ token: parsed.data.token, user });
    return noStoreJson({ ok: true, businessId: result.businessId, role: result.role });
  });
}
