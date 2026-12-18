import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { noStoreJson } from "@/lib/security/origin";
import { mintVoiceToken } from "@/lib/voice/token";

export const dynamic = "force-dynamic";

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
    const result = await mintVoiceToken({
      user,
      businessId: access.business.id,
      conversationId: parsed.data.conversationId,
      clientCallId: parsed.data.clientCallId,
    });
    if (!result.ok) {
      return noStoreJson(result, result.status);
    }
    // Only the short-lived JWT leaves the server; secrets never do.
    return noStoreJson(result);
  });
}
