import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { reconcileUnknownSend } from "@/lib/messages/reconcile";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "send_messages");
    const json = await request.json();
    const parsed = z.object({ sendRequestId: z.string().uuid() }).safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid request." }, 400);
    const result = await reconcileUnknownSend(parsed.data.sendRequestId, access.business.id);
    return noStoreJson(result);
  });
}
