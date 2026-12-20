import { withBusinessJson } from "@/lib/api/guard";
import { requirePermission } from "@/lib/business/permissions";
import { MAX_BULK_CONVERSATION_DELETE, deleteConversations } from "@/lib/messages/deletes";
import { inboxPage, globalUnreadCount, unreadConversationCount } from "@/lib/messages/queries";
import { startOutboundConversation } from "@/lib/messages/new-outbound";
import { noStoreJson } from "@/lib/security/origin";
import { z } from "zod";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "view_conversations");
    const url = new URL(request.url);
    const query = url.searchParams.get("q") ?? undefined;
    const unreadOnly = url.searchParams.get("unread") === "1";
    const updatedAfterRaw = url.searchParams.get("updatedAfter");
    const updatedAfter = updatedAfterRaw ? new Date(updatedAfterRaw) : null;
    if (updatedAfter && !Number.isFinite(updatedAfter.getTime())) return noStoreJson({ error: "Invalid date." }, 400);
    let cursor = null;
    const cursorRaw = url.searchParams.get("cursor");
    if (cursorRaw) {
      try {
        cursor = z.object({ at: z.iso.datetime().nullable(), updatedAt: z.iso.datetime(), id: z.string().uuid() })
          .parse(JSON.parse(cursorRaw));
      } catch { return noStoreJson({ error: "Invalid cursor." }, 400); }
    }
    const page = await inboxPage({
      businessId: access.business.id,
      userId: user.id,
      query,
      unreadOnly,
      status: url.searchParams.get("status") ?? undefined,
      assignedTo: url.searchParams.get("assigned") ?? undefined,
      updatedAfter,
      cursor,
    });
    const unreadCount = await unreadConversationCount(user.id, access.business.id);
    return noStoreJson({ ...page, unreadCount, globalUnreadCount: await globalUnreadCount(user.id) });
  });
}

export async function POST(request: Request) {
  return withBusinessJson(request, async (_user, access) => {
    requirePermission(access, "send_messages");
    const json = await request.json();
    const parsed = z.object({ phone: z.string().min(5).max(32), confirm: z.literal(true) }).safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Confirm a single recipient number.", code: "BAD_REQUEST" }, 400);
    }
    const conversation = await startOutboundConversation(access.business.id, parsed.data.phone);
    return noStoreJson({ id: conversation.id });
  });
}

export async function DELETE(request: Request) {
  return withBusinessJson(request, async (user, access) => {
    requirePermission(access, "manage_workspace");
    let json: unknown;
    try {
      json = await request.json();
    } catch {
      return noStoreJson({ error: "Invalid delete request.", code: "BAD_REQUEST" }, 400);
    }
    const parsed = z
      .object({ ids: z.array(z.string().uuid()).min(1).max(MAX_BULK_CONVERSATION_DELETE) })
      .safeParse(json);
    if (!parsed.success) {
      return noStoreJson({ error: "Invalid delete request.", code: "BAD_REQUEST" }, 400);
    }
    return noStoreJson(await deleteConversations({ businessId: access.business.id, ids: parsed.data.ids, userId: user.id }));
  });
}
