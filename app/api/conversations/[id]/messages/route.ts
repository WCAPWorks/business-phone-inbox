import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { MAX_BULK_MESSAGE_DELETE, clearConversation, deleteMessages } from "@/lib/messages/deletes";
import { globalUnreadCount, getThreadState, needsReadAdvance, listMessages, markRead, threadRevision } from "@/lib/messages/queries";
import { noStoreJson } from "@/lib/security/origin";
import { z } from "zod";

export const dynamic = "force-dynamic";

const deleteSchema = z
  .object({
    messageIds: z.array(z.string().uuid()).min(1).max(MAX_BULK_MESSAGE_DELETE).optional(),
    clear: z.literal(true).optional(),
  })
  .refine((value) => value.clear === true || (value.messageIds && value.messageIds.length > 0), {
    message: "Nothing to delete.",
  });

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "view_conversations");
    const { id } = await context.params;
    const conversation = await getThreadState(access.business.id, id, user.id);
    if (!conversation) return noStoreJson({ error: "Not found." }, 404);
    const url = new URL(request.url);
    const after = url.searchParams.get("after");
    const before = url.searchParams.get("before");
    if ([after, before].some((value) => value && !Number.isFinite(new Date(value).getTime()))) {
      return noStoreJson({ error: "Invalid date." }, 400);
    }
    const revision = threadRevision(conversation);
    if (!after && !before && url.searchParams.get("revision") === revision) {
      const advanced = needsReadAdvance(conversation);
      if (advanced) await markRead(user.id, access.business.id, id, conversation.lastMessageAt);
      return noStoreJson({ unchanged: true, revision, ...(advanced ? { globalUnreadCount: await globalUnreadCount(user.id) } : {}) });
    }
    const items = await listMessages({
      businessId: access.business.id,
      businessSlug: access.business.slug,
      conversationId: id,
      after: after ? new Date(after) : null,
      before: before ? new Date(before) : null,
    });
    if (!before && needsReadAdvance(conversation)) await markRead(user.id, access.business.id, id, conversation.lastMessageAt);
    return noStoreJson({ items, revision, globalUnreadCount: await globalUnreadCount(user.id) });
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_workspace");
    const { id } = await context.params;
    if (!z.string().uuid().safeParse(id).success) return noStoreJson({ error: "Not found." }, 404);
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid delete request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = deleteSchema.safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Invalid delete request.", code: "BAD_REQUEST" }, 400);
    }
    if (parsed.data.clear === true) {
      return noStoreJson(await clearConversation({ businessId: access.business.id, conversationId: id, userId: user.id }));
    }
    return noStoreJson(
      await deleteMessages({
        businessId: access.business.id,
        conversationId: id,
        messageIds: parsed.data.messageIds ?? [],
        userId: user.id,
      }),
    );
  });
}
