import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { startCellularCall } from "@/lib/voice/cellular";

export const dynamic = "force-dynamic";

// Only the conversation and idempotency key come from the browser. The
// operator callback number is resolved server-side from the signed-in user,
// unknown fields (to/callbackNumber/from) are stripped, never honored.
const bodySchema = z.object({
  conversationId: z.string().uuid(),
  clientCallId: z.string().uuid(),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "make_calls");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid call request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Invalid call request.", code: "BAD_REQUEST" }, 400);
    }
    const result = await startCellularCall({
      user,
      businessId: access.business.id,
      conversationId: parsed.data.conversationId,
      clientCallId: parsed.data.clientCallId,
    });
    if (!result.ok) {
      return noStoreJson(result, result.status);
    }
    // Call identifiers only: the operator's private callback number and the
    // Twilio leg SID never leave the server in this response.
    return noStoreJson(result);
  });
}
