import { after } from "next/server";
import { z } from "zod";
import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { sendOutboundSms } from "@/lib/messages/send";
import { noStoreJson } from "@/lib/security/origin";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const bodySchema = z.object({
  conversationId: z.string().uuid(),
  body: z.string().max(1600),
  attachmentIds: z.array(z.string().uuid()).max(3).optional(),
  clientRequestId: z.string().uuid(),
});

export async function POST(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "send_messages");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid send request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Invalid send request.", code: "BAD_REQUEST" }, 400);
    }
    const result = await sendOutboundSms({
      user,
      businessId: access.business.id,
      businessSlug: access.business.slug,
      attachmentIds: parsed.data.attachmentIds,
      conversationId: parsed.data.conversationId,
      body: parsed.data.body,
      clientRequestId: parsed.data.clientRequestId,
    }, after);
    if (!result.ok) {
      return noStoreJson(result, result.status);
    }
    return noStoreJson(result);
  });
}
