import { and, eq } from "drizzle-orm";
import { auditEvents, authUsers, businessMemberships, conversationNotes, conversations, savedReplies } from "@/db/schema";
import { BusinessError } from "@/lib/business/access";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/crypto";

function httpError(status: number, code: string, message: string) {
  return new BusinessError(status, code, message);
}

export const CONVERSATION_STATUSES = ["open", "resolved", "archived"] as const;
export const CONVERSATION_PRIORITIES = ["low", "normal", "high"] as const;

export type ConversationCollabPatch = {
  assignedToUserId?: string | null;
  status?: (typeof CONVERSATION_STATUSES)[number];
  pinned?: boolean;
  priority?: (typeof CONVERSATION_PRIORITIES)[number];
  expectedUpdatedAt?: string | null;
};

/**
 * Assignment/status/pin/priority updates with optional optimistic
 * concurrency: when expectedUpdatedAt is supplied, the UPDATE only lands if
 * nobody else changed the conversation first (409 otherwise), so two
 * operators cannot silently overwrite each other.
 */
export async function updateConversationCollab(input: {
  businessId: string;
  conversationId: string;
  patch: ConversationCollabPatch;
}) {
  const db = await getDb();
  const now = new Date();
  const set: Partial<typeof conversations.$inferInsert> = { updatedAt: now };

  if (input.patch.assignedToUserId !== undefined) {
    if (input.patch.assignedToUserId === null) {
      set.assignedToUserId = null;
      set.assignedToName = null;
    } else {
      const [member] = await db.select({ userId: businessMemberships.userId }).from(businessMemberships)
        .where(and(
          eq(businessMemberships.businessId, input.businessId),
          eq(businessMemberships.userId, input.patch.assignedToUserId),
          eq(businessMemberships.status, "active"),
        )).limit(1);
      if (!member) throw httpError(400, "BAD_ASSIGNEE", "That person is not an active member of this business.");
      set.assignedToUserId = member.userId;
      set.assignedToName = null; // Display name resolves from membership at read time in the UI.
    }
  }
  if (input.patch.status !== undefined) set.status = input.patch.status;
  if (input.patch.pinned !== undefined) set.pinnedAt = input.patch.pinned ? now : null;
  if (input.patch.priority !== undefined) set.priority = input.patch.priority;

  const filters = [
    eq(conversations.id, input.conversationId),
    eq(conversations.businessId, input.businessId),
  ];
  if (input.patch.expectedUpdatedAt) {
    const expected = new Date(input.patch.expectedUpdatedAt);
    if (Number.isFinite(expected.getTime())) filters.push(eq(conversations.updatedAt, expected));
  }
  const updated = await db.update(conversations).set(set).where(and(...filters)).returning();
  const row = updated[0];
  if (!row) {
    const [existing] = await db.select({ id: conversations.id }).from(conversations)
      .where(and(eq(conversations.id, input.conversationId), eq(conversations.businessId, input.businessId))).limit(1);
    if (!existing) throw httpError(404, "NOT_FOUND", "Conversation not found.");
    throw httpError(409, "CONFLICT", "This conversation changed while you were working. Refresh and try again.");
  }
  return row;
}

export async function resolveMemberDisplayName(userId: string): Promise<string> {
  const db = await getDb();
  const [row] = await db
    .select({ name: authUsers.name, email: authUsers.email })
    .from(authUsers)
    .where(eq(authUsers.id, userId))
    .limit(1);
  if (row) return row.name?.trim() || row.email.split("@")[0] || "Team member";
  if (userId.startsWith("test:")) return userId.slice(5).split("@")[0] || "Team member";
  return "Team member";
}

export async function conversationCollabDto(row: typeof conversations.$inferSelect) {
  return {
    id: row.id,
    assignedToUserId: row.assignedToUserId,
    assignedToName: row.assignedToUserId ? await resolveMemberDisplayName(row.assignedToUserId) : null,
    status: row.status,
    pinnedAt: row.pinnedAt?.toISOString() ?? null,
    priority: row.priority,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Internal notes. Notes live in their own table and are never passed to the
 * SMS send path, so they cannot be transmitted to customers.
 */
export async function createConversationNote(input: {
  businessId: string;
  conversationId: string;
  author: { id: string; name: string };
  body: string;
  mentions?: string[];
}) {
  const body = input.body.replace(/\r\n/g, "\n").trim().slice(0, 4000);
  if (!body) throw httpError(400, "EMPTY_NOTE", "Note cannot be empty.");
  const db = await getDb();
  const [conversation] = await db.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.id, input.conversationId), eq(conversations.businessId, input.businessId))).limit(1);
  if (!conversation) throw httpError(404, "NOT_FOUND", "Conversation not found.");
  const mentions = (input.mentions ?? []).map((m) => m.trim()).filter(Boolean).slice(0, 20);
  const inserted = await db.insert(conversationNotes).values({
    id: newId(),
    businessId: input.businessId,
    conversationId: input.conversationId,
    authorUserId: input.author.id,
    authorName: input.author.name,
    body,
    mentions: mentions.length ? mentions : null,
    createdAt: new Date(),
  }).returning();
  const row = inserted[0];
  if (!row) throw httpError(500, "NOTE_FAILED", "Could not save the note.");
  return {
    id: row.id,
    body: row.body,
    authorName: row.authorName,
    authorUserId: row.authorUserId,
    mentions: row.mentions ?? [],
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listConversationNotes(businessId: string, conversationId: string) {
  const db = await getDb();
  const rows = await db.select().from(conversationNotes)
    .where(and(eq(conversationNotes.businessId, businessId), eq(conversationNotes.conversationId, conversationId)))
    .orderBy(conversationNotes.createdAt)
    .limit(200);
  return rows.map((row) => ({
    id: row.id,
    body: row.body,
    authorName: row.authorName,
    authorUserId: row.authorUserId,
    mentions: row.mentions ?? [],
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function listSavedReplies(businessId: string, userId: string) {
  const db = await getDb();
  const rows = await db.select().from(savedReplies)
    .where(and(eq(savedReplies.businessId, businessId)))
    .orderBy(savedReplies.createdAt)
    .limit(200);
  return rows
    .filter((row) => row.userId === null || row.userId === userId)
    .map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      shared: row.userId === null,
      updatedByUserId: row.updatedByUserId ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
}

export async function createSavedReply(input: {
  businessId: string;
  userId: string;
  title: string;
  body: string;
  shared: boolean;
  canManageShared?: boolean;
}) {
  // Creating a workspace-shared reply is team management, matching the
  // PATCH rule for private-to-shared promotion.
  if (input.shared && !input.canManageShared) {
    throw httpError(403, "FORBIDDEN_ROLE", "Your role does not allow shared saved replies.");
  }
  const title = input.title.trim().slice(0, 80);
  const body = input.body.replace(/\r\n/g, "\n").trim().slice(0, 1600);
  if (!title || !body) throw httpError(400, "BAD_SAVED_REPLY", "Give the saved reply a title and message text.");
  const db = await getDb();
  const now = new Date();
  const inserted = await db.insert(savedReplies).values({
    id: newId(),
    businessId: input.businessId,
    userId: input.shared ? null : input.userId,
    title,
    body,
    createdAt: now,
    updatedAt: now,
  }).returning();
  const row = inserted[0];
  if (!row) throw httpError(500, "SAVE_FAILED", "Could not save the reply.");
  return { id: row.id, title: row.title, body: row.body, shared: row.userId === null };
}

export async function deleteSavedReply(input: { businessId: string; userId: string; id: string; canManageShared: boolean }) {
  const db = await getDb();
  const [row] = await db.select().from(savedReplies)
    .where(and(eq(savedReplies.id, input.id), eq(savedReplies.businessId, input.businessId))).limit(1);
  if (!row) throw httpError(404, "NOT_FOUND", "Saved reply not found.");
  if (row.userId !== null && row.userId !== input.userId) {
    throw httpError(403, "FORBIDDEN", "That saved reply belongs to another operator.");
  }
  if (row.userId === null && row.userId !== input.userId && !input.canManageShared) {
    throw httpError(403, "FORBIDDEN", "Only owners and administrators can delete shared saved replies.");
  }
  await db.delete(savedReplies).where(eq(savedReplies.id, input.id));
  return { ok: true as const };
}

export async function updateSavedReply(input: {
  businessId: string;
  userId: string;
  id: string;
  title: string;
  body: string;
  shared: boolean;
  canManageShared: boolean;
}) {
  const title = input.title.trim().slice(0, 80);
  const body = input.body.replace(/\r\n/g, "\n").trim().slice(0, 1600);
  if (!title || !body) throw httpError(400, "BAD_SAVED_REPLY", "Give the saved reply a title and message text.");
  const db = await getDb();
  const [row] = await db.select().from(savedReplies)
    .where(and(eq(savedReplies.id, input.id), eq(savedReplies.businessId, input.businessId))).limit(1);
  if (!row) throw httpError(404, "NOT_FOUND", "Saved reply not found.");
  if (row.userId !== null && row.userId !== input.userId) {
    throw httpError(403, "FORBIDDEN", "That saved reply belongs to another operator.");
  }
  if (row.userId === null && !input.canManageShared) {
    throw httpError(403, "FORBIDDEN", "Only owners and administrators can edit shared saved replies.");
  }
  if (input.shared && !input.canManageShared && row.userId !== null) {
    throw httpError(403, "FORBIDDEN", "Only owners and administrators can share a saved reply with the team.");
  }
  const updated = await db.update(savedReplies)
    .set({ title, body, userId: input.shared ? null : (row.userId ?? input.userId), updatedByUserId: input.userId, updatedAt: new Date() })
    .where(eq(savedReplies.id, input.id))
    .returning();
  const updatedRow = updated[0];
  if (!updatedRow) throw httpError(500, "SAVE_FAILED", "Could not save the reply.");
  return { id: updatedRow.id, title: updatedRow.title, body: updatedRow.body, shared: updatedRow.userId === null, updatedByUserId: updatedRow.updatedByUserId ?? null };
}

export async function deleteConversationNote(input: {
  businessId: string;
  conversationId: string;
  id: string;
  userId: string;
  canManageTeam: boolean;
}) {
  const db = await getDb();
  const [row] = await db.select().from(conversationNotes)
    .where(and(eq(conversationNotes.id, input.id), eq(conversationNotes.conversationId, input.conversationId), eq(conversationNotes.businessId, input.businessId))).limit(1);
  if (!row) throw httpError(404, "NOT_FOUND", "Note not found.");
  if (row.authorUserId !== input.userId && !input.canManageTeam) {
    throw httpError(403, "FORBIDDEN", "Only the note author, owner, or administrator can delete this note.");
  }
  await db.delete(conversationNotes).where(eq(conversationNotes.id, input.id));
  await db.insert(auditEvents).values({
    id: newId(),
    businessId: input.businessId,
    userId: input.userId,
    action: "conversation_note.deleted",
    targetType: "conversation_note",
    targetId: input.id,
    outcome: row.authorUserId === input.userId ? "author" : "manager",
    createdAt: new Date(),
  });
  return { ok: true as const };
}
