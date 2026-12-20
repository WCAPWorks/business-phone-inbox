import { z } from "zod";
import { withMobileBusiness } from "@/lib/api/mobile-guard";
import { requirePermission } from "@/lib/business/permissions";
import { getConversation } from "@/lib/messages/queries";
import { noStoreJson } from "@/lib/security/origin";
import { mintVoiceToken } from "@/lib/voice/token";

export const dynamic = "force-dynamic";
const schema = z.object({ conversationId: z.string().uuid(), clientCallId: z.string().uuid() }).strict();
export async function POST(request: Request) {
  return withMobileBusiness(request, async (user, access) => {
    requirePermission(access, "make_calls");
    const body = schema.safeParse(await request.json().catch(() => null));
    if (!body.success) return noStoreJson({ error: "Invalid call request." }, 400);
    const result = await mintVoiceToken({ user, businessId: access.business.id, ...body.data, mode: "native" });
    if (!result.ok) return noStoreJson(result, result.status);
    const conversation = await getConversation(access.business.id, body.data.conversationId);
    if (!conversation) return noStoreJson({ error: "Conversation not found." }, 404);
    return noStoreJson({ ...result, to: conversation.remotePhoneE164 });
  });
}
