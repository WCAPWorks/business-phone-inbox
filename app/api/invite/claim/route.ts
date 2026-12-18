import { z } from "zod";
import { withUserJson } from "@/lib/api/guard";
import { claimInviteByToken } from "@/lib/business/invites";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ token: z.string().min(8).max(512) });

export async function POST(request: Request) {
  return withUserJson(request, async (user) => {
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
