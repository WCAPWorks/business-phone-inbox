import { and, desc, eq, inArray } from "drizzle-orm";
import { auditEvents, calls, conversationReads, conversations, messages, rateLimitEvents, sendRequests } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { logInfo } from "@/lib/logging";
import { previewText } from "@/lib/time";

export const MAX_BULK_MESSAGE_DELETE = 100;
export const MAX_BULK_CONVERSATION_DELETE = 20;

function notFound(message: string): Error {
  return Object.assign(new Error(message), { status: 404, code: "NOT_FOUND" });
}

export async function recordAudit(input: {
  userId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  outcome: string;
  businessId?: string | null;
}) {
  const db = await getDb();
  await db.insert(auditEvents).values({
    id: newId(),
    businessId: input.businessId ?? null,
    userId: input.userId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    outcome: input.outcome,
    createdAt: new Date(),
  });
}

async function requireConversation(businessId: string, id: string) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.businessId, businessId)))
    .limit(1);
  if (!row) throw notFound("Conversation not found.");
  return row;
}

/* Keep the inbox row consistent after message deletes: it mirrors the newest
   remaining message, or blanks when the conversation is empty. */
async function refreshConversationSummary(conversationId: string) {
  const db = await getDb();
  const [latest] = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (!latest) {
    await db
      .update(conversations)
      .set({ lastMessagePreview: null, lastMessageDirection: null, lastMessageAt: null, updatedAt: new Date() })
      .where(eq(conversations.id, conversationId));
    return;
  }
  await db
    .update(conversations)
    .set({
      lastMessagePreview: previewText(latest.body || (latest.numMedia > 0 ? "Attachment" : "")),
      lastMessageDirection: latest.direction,
      lastMessageAt: latest.createdAt,
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversationId));
}

export async function deleteMessage(input: { businessId: string; conversationId: string; messageId: string; userId: string }) {
  const db = await getDb();
  await requireConversation(input.businessId, input.conversationId);
  const [existing] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, input.messageId), eq(messages.conversationId, input.conversationId)))
    .limit(1);
  if (!existing) throw notFound("Message not found.");
  await db.delete(messages).where(eq(messages.id, input.messageId));
  await refreshConversationSummary(input.conversationId);
  await recordAudit({
    userId: input.userId,
          businessId: input.businessId,
    action: "message.delete",
    targetType: "message",
    targetId: input.messageId,
    outcome: "deleted",
  });
  logInfo("message.deleted", { conversationId: input.conversationId });
  return { deletedId: input.messageId };
}

export async function deleteMessages(input: { businessId: string; conversationId: string; messageIds: string[]; userId: string }) {
  const db = await getDb();
  await requireConversation(input.businessId, input.conversationId);
  const ids = [...new Set(input.messageIds)].slice(0, MAX_BULK_MESSAGE_DELETE);
  if (ids.length === 0) throw notFound("Message not found.");
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.conversationId, input.conversationId), inArray(messages.id, ids)));
  const found = new Set(rows.map((row) => row.id));
  const deletedIds = ids.filter((id) => found.has(id));
  const missingIds = ids.filter((id) => !found.has(id));
  if (deletedIds.length > 0) {
    await db.delete(messages).where(inArray(messages.id, deletedIds));
    await refreshConversationSummary(input.conversationId);
    await recordAudit({
      userId: input.userId,
          businessId: input.businessId,
      action: "message.delete_bulk",
      targetType: "conversation",
      targetId: input.conversationId,
      outcome: `deleted:${deletedIds.length}`,
    });
    logInfo("message.deleted_bulk", { conversationId: input.conversationId, count: deletedIds.length });
  }
  return { deletedIds, missingIds };
}

export async function clearConversation(input: { businessId: string; conversationId: string; userId: string }) {
  const db = await getDb();
  await requireConversation(input.businessId, input.conversationId);
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.conversationId, input.conversationId));
  await db.delete(messages).where(eq(messages.conversationId, input.conversationId));
  await refreshConversationSummary(input.conversationId);
  await recordAudit({
    userId: input.userId,
          businessId: input.businessId,
    action: "conversation.clear",
    targetType: "conversation",
    targetId: input.conversationId,
    outcome: `deleted:${rows.length}`,
  });
  logInfo("conversation.cleared", { conversationId: input.conversationId, count: rows.length });
  return { cleared: true, deletedCount: rows.length };
}

async function deleteConversationChildren(conversationId: string) {
  const db = await getDb();
  // FK order: children first, then the conversation row itself.
  // The child tables are independent of each other: run them concurrently
  // (Neon HTTP is one round trip per query, so this is ~4x faster).
  await Promise.all([
    db.delete(calls).where(eq(calls.conversationId, conversationId)),
    db.delete(messages).where(eq(messages.conversationId, conversationId)),
    db.delete(sendRequests).where(eq(sendRequests.conversationId, conversationId)),
    db.delete(conversationReads).where(eq(conversationReads.conversationId, conversationId)),
    db.delete(rateLimitEvents).where(eq(rateLimitEvents.conversationId, conversationId)),
  ]);
}

export async function deleteConversation(input: { businessId: string; conversationId: string; userId: string }) {
  const db = await getDb();
  await requireConversation(input.businessId, input.conversationId);
  await deleteConversationChildren(input.conversationId);
  await db.delete(conversations).where(eq(conversations.id, input.conversationId));
  await recordAudit({
    userId: input.userId,
          businessId: input.businessId,
    action: "conversation.delete",
    targetType: "conversation",
    targetId: input.conversationId,
    outcome: "deleted",
  });
  logInfo("conversation.deleted", { conversationId: input.conversationId });
  return { deletedId: input.conversationId };
}

export async function deleteConversations(input: { businessId: string; ids: string[]; userId: string }) {
  const db = await getDb();
  const ids = [...new Set(input.ids)].slice(0, MAX_BULK_CONVERSATION_DELETE);
  if (ids.length === 0) return { deletedIds: [], missingIds: [] };
  const rows = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(and(eq(conversations.businessId, input.businessId), inArray(conversations.id, ids)));
  const found = new Set(rows.map((row) => row.id));
  const deletedIds = ids.filter((id) => found.has(id));
  const missingIds = ids.filter((id) => !found.has(id));
  // Different conversations touch disjoint rows: fan out, then delete parents.
  await Promise.all(deletedIds.map((id) => deleteConversationChildren(id)));
  if (deletedIds.length > 0) {
    await db.delete(conversations).where(inArray(conversations.id, deletedIds));
    await Promise.all(
      deletedIds.map((id) =>
        recordAudit({
          userId: input.userId,
          businessId: input.businessId,
          action: "conversation.delete",
          targetType: "conversation",
          targetId: id,
          outcome: "deleted",
        }),
      ),
    );
    logInfo("conversation.deleted_bulk", { count: deletedIds.length });
  }
  return { deletedIds, missingIds };
}
