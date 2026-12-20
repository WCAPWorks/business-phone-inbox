import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { cancelCellularCall } from "@/lib/voice/cellular";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  callId: z.string().uuid(),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "make_calls");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid hangup request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Invalid hangup request.", code: "BAD_REQUEST" }, 400);
    }
    const result = await cancelCellularCall({ callId: parsed.data.callId, businessId: access.business.id, userId: user.id });
    if (!result.ok) {
      return noStoreJson(result, result.status);
    }
    return noStoreJson(result);
  });
}
