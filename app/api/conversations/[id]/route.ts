import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { deleteConversation } from "@/lib/messages/deletes";
import { getConversation, markRead, updateDisplayName } from "@/lib/messages/queries";
import { CONVERSATION_PRIORITIES, CONVERSATION_STATUSES, conversationCollabDto, updateConversationCollab } from "@/lib/messages/collaboration";
import { formatPhoneDisplay } from "@/lib/phone";
import { noStoreJson } from "@/lib/security/origin";
import { z } from "zod";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await context.params;
    const conversation = await getConversation(access.business.id, id);
    if (!conversation) return noStoreJson({ error: "Not found." }, 404);
    await markRead(user.id, access.business.id, id, conversation.lastMessageAt);
    return noStoreJson({
      ...(await conversationCollabDto(conversation)),
      id: conversation.id,
      displayName: conversation.displayName,
      phone: conversation.remotePhoneE164,
      phoneDisplay: formatPhoneDisplay(conversation.remotePhoneE164),
      optedOut: Boolean(conversation.optedOutAt),
      optOutType: conversation.optOutType,
    });
  });
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await context.params;
    const conversation = await getConversation(access.business.id, id);
    if (!conversation) return noStoreJson({ error: "Not found." }, 404);
    const json = await request.json();
    const parsed = z.object({
      displayName: z.string().max(80).nullable().optional(),
      assignedToUserId: z.string().max(200).nullable().optional(),
      status: z.enum(CONVERSATION_STATUSES).optional(),
      pinned: z.boolean().optional(),
      priority: z.enum(CONVERSATION_PRIORITIES).optional(),
      expectedUpdatedAt: z.string().max(64).nullable().optional(),
    }).safeParse(json);
    if (!parsed.success) return noStoreJson({ error: "Invalid conversation update." }, 400);
    if (parsed.data.displayName !== undefined) {
      const displayName = await updateDisplayName(access.business.id, id, parsed.data.displayName);
      return noStoreJson({ displayName });
    }
    const row = await updateConversationCollab({
      businessId: access.business.id,
      conversationId: id,
      patch: {
        assignedToUserId: parsed.data.assignedToUserId,
        status: parsed.data.status,
        pinned: parsed.data.pinned,
        priority: parsed.data.priority,
        expectedUpdatedAt: parsed.data.expectedUpdatedAt ?? null,
      },
    });
    return noStoreJson(await conversationCollabDto(row));
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_workspace");
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return noStoreJson({ error: "Not found." }, 404);
    await deleteConversation({ businessId: access.business.id, conversationId: id, userId: user.id });
    return noStoreJson({ ok: true });
  });
}
