import { and, count, desc, eq, gt, ilike, isNull, lt, or, sql } from "drizzle-orm";
import { businessMemberships, businesses, conversationReads, conversations, messages } from "@/db/schema";
import { getDb } from "@/lib/db";
import { formatPhoneDisplay } from "@/lib/phone";
import { previewText } from "@/lib/time";
import { mapTwilioStatus } from "@/lib/twilio/status";
import { INBOX_PAGE_SIZE, MESSAGE_PAGE_SIZE } from "@/lib/constants";
import type { InboxItem, MessageDto } from "@/lib/messages/types";

export type InboxCursor = { at: string | null; updatedAt: string; id: string };
type InboxInput = {
  businessId: string;
  userId: string;
  query?: string;
  unreadOnly?: boolean;
  status?: string;
  assignedTo?: string;
  updatedAfter?: Date | null;
  cursor?: InboxCursor | null;
};

// Unread has always meant any newer message, including another operator's
// outbound reply. Do not replace this with an inbound-message count.
function unreadCondition() {
  return and(sql`${conversations.lastMessageAt} IS NOT NULL`,
    or(isNull(conversationReads.lastReadAt), gt(conversations.lastMessageAt, conversationReads.lastReadAt)));
}

export async function inboxPage(input: InboxInput) {
  const db = await getDb();
  const filters = [eq(conversations.businessId, input.businessId)];
  if (input.query) {
    // position() treats %, _ and backslashes literally, just like JS includes.
    const q = input.query.toLowerCase();
    const phone = input.query.replace(/\s/g, "");
    filters.push(sql`(position(${q} in lower(coalesce(${conversations.displayName}, '') || ' ' || ${conversations.remotePhoneE164})) > 0
      OR position(${phone} in ${conversations.remotePhoneE164}) > 0)`);
  }
  if (input.unreadOnly) filters.push(unreadCondition()!);
  if (input.status && ["open", "resolved", "archived"].includes(input.status)) {
    filters.push(eq(conversations.status, input.status));
  }
  if (input.assignedTo === "me") filters.push(eq(conversations.assignedToUserId, input.userId));
  else if (input.assignedTo === "none") filters.push(isNull(conversations.assignedToUserId));
  else if (input.assignedTo) filters.push(eq(conversations.assignedToUserId, input.assignedTo));
  if (input.updatedAfter) filters.push(or(isNull(conversations.lastMessageAt), gt(conversations.lastMessageAt, input.updatedAfter))!);
  if (input.cursor) {
    const c = input.cursor;
    const tie = or(sql`${conversations.updatedAt} < ${c.updatedAt}::timestamptz`,
      and(sql`${conversations.updatedAt} = ${c.updatedAt}::timestamptz`, lt(conversations.id, c.id)));
    // Preserve PostgreSQL's existing DESC NULLS FIRST ordering for empty threads.
    filters.push(c.at === null
      ? or(sql`${conversations.lastMessageAt} IS NOT NULL`, and(isNull(conversations.lastMessageAt), tie))!
      : or(sql`${conversations.lastMessageAt} < ${c.at}::timestamptz`, and(sql`${conversations.lastMessageAt} = ${c.at}::timestamptz`, tie))!);
  }
  const rows = await db.select({
    id: conversations.id, displayName: conversations.displayName, phone: conversations.remotePhoneE164,
    preview: conversations.lastMessagePreview, lastDirection: conversations.lastMessageDirection,
    lastMessageAt: conversations.lastMessageAt, optedOutAt: conversations.optedOutAt,
    assignedToUserId: conversations.assignedToUserId, assignedToName: conversations.assignedToName,
    status: conversations.status, pinnedAt: conversations.pinnedAt, priority: conversations.priority,
    lastReadAt: conversationReads.lastReadAt,
    cursorAt: sql<string | null>`to_char(${conversations.lastMessageAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    cursorUpdatedAt: sql<string>`to_char(${conversations.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
  }).from(conversations).leftJoin(conversationReads,
    and(eq(conversationReads.conversationId, conversations.id), eq(conversationReads.userId, input.userId)))
    .where(and(...filters))
    .orderBy(desc(conversations.lastMessageAt), desc(conversations.updatedAt), desc(conversations.id))
    .limit(INBOX_PAGE_SIZE + 1);
  const page = rows.slice(0, INBOX_PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor = rows.length > INBOX_PAGE_SIZE && last
    ? { at: last.cursorAt, updatedAt: last.cursorUpdatedAt, id: last.id } : null;
  const items: InboxItem[] = page.map((row) => ({
    id: row.id, displayName: row.displayName, phone: row.phone, phoneDisplay: formatPhoneDisplay(row.phone),
    preview: row.preview, lastDirection: row.lastDirection, lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
    unreadCount: row.lastMessageAt && (!row.lastReadAt || row.lastMessageAt > row.lastReadAt) ? 1 : 0,
    optedOut: Boolean(row.optedOutAt),
    assignedToUserId: row.assignedToUserId,
    assignedToName: row.assignedToName,
    status: row.status,
    pinnedAt: row.pinnedAt?.toISOString() ?? null,
    priority: row.priority,
  }));
  return { items, nextCursor };
}

export async function listInbox(input: InboxInput): Promise<InboxItem[]> {
  return (await inboxPage(input)).items;
}

export async function unreadConversationCount(userId: string, businessId: string) {
  const db = await getDb();
  const [row] = await db.select({ n: count() }).from(conversations)
    .leftJoin(conversationReads, and(eq(conversationReads.conversationId, conversations.id), eq(conversationReads.userId, userId)))
    .where(and(eq(conversations.businessId, businessId), unreadCondition()));
  return row?.n ?? 0;
}

/** App icon counts unread conversations across current active memberships. */
export async function globalUnreadCount(userId: string) {
  const db = await getDb();
  const [row] = await db.select({ n: count() }).from(conversations)
    .innerJoin(businessMemberships, and(eq(businessMemberships.businessId, conversations.businessId),
      eq(businessMemberships.userId, userId), eq(businessMemberships.status, "active")))
    .leftJoin(conversationReads, and(eq(conversationReads.conversationId, conversations.id), eq(conversationReads.userId, userId)))
    .where(unreadCondition());
  return row?.n ?? 0;
}

export async function findAuthorizedConversation(userId: string, conversationId: string) {
  const db = await getDb();
  const [row] = await db
    .select({ id: conversations.id, slug: businesses.slug })
    .from(conversations)
    .innerJoin(businesses, eq(businesses.id, conversations.businessId))
    .innerJoin(
      businessMemberships,
      and(
        eq(businessMemberships.businessId, conversations.businessId),
        eq(businessMemberships.userId, userId),
        eq(businessMemberships.status, "active"),
      ),
    )
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return row ?? null;
}

export async function getConversation(businessId: string, id: string) {
  const db = await getDb();
  const [row] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.businessId, businessId)))
    .limit(1);
  return row ?? null;
}

export async function getThreadState(businessId: string, id: string, userId: string) {
  const db = await getDb();
  const [row] = await db.select({
    id: conversations.id, messageRevision: conversations.messageRevision, updatedAt: conversations.updatedAt,
    lastMessageAt: conversations.lastMessageAt, lastReadAt: conversationReads.lastReadAt,
  }).from(conversations).leftJoin(conversationReads,
    and(eq(conversationReads.conversationId, conversations.id), eq(conversationReads.userId, userId)))
    .where(and(eq(conversations.id, id), eq(conversations.businessId, businessId))).limit(1);
  return row ?? null;
}

export function needsReadAdvance(state: { lastMessageAt: Date | null; lastReadAt: Date | null }) {
  return Boolean(state.lastMessageAt && (!state.lastReadAt || state.lastMessageAt > state.lastReadAt));
}

export async function listMessages(input: {
  businessId: string;
  businessSlug: string;
  conversationId: string;
  before?: Date | null;
  after?: Date | null;
  limit?: number;
}) {
  const db = await getDb();
  const limit = Math.min(Math.max(input.limit ?? MESSAGE_PAGE_SIZE, 1), 200);
  const filters = [eq(messages.conversationId, input.conversationId), eq(messages.businessId, input.businessId)];
  if (input.before) filters.push(lt(messages.createdAt, input.before));
  if (input.after) filters.push(gt(messages.createdAt, input.after));
  const rows = await db
    .select({ id: messages.id, direction: messages.direction, body: messages.body, createdAt: messages.createdAt,
      providerStatus: messages.providerStatus, errorCode: messages.errorCode, errorMessage: messages.errorMessage,
      sentByName: messages.sentByName, numMedia: messages.numMedia, media: messages.media, numSegments: messages.numSegments })
    .from(messages)
    .where(and(...filters))
    .orderBy(input.after ? messages.createdAt : desc(messages.createdAt), input.after ? messages.id : desc(messages.id))
    .limit(limit);

  const ordered = input.after ? rows : [...rows].reverse();
  return ordered.map((row) => toDto(row, input.businessSlug));
}

type MessageDtoRow = Pick<typeof messages.$inferSelect,
  "id" | "direction" | "body" | "createdAt" | "providerStatus" | "errorCode" | "errorMessage" | "sentByName" | "numMedia" | "media" | "numSegments">;

export function toDto(row: MessageDtoRow, businessSlug: string): MessageDto {
  return {
    id: row.id,
    direction: row.direction as MessageDto["direction"],
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    providerStatus: row.providerStatus,
    delivery: row.direction === "outbound" ? mapTwilioStatus(row.providerStatus) : "delivered",
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    sentByName: row.sentByName,
    numMedia: row.numMedia,
    media: Array.from({ length: Math.min(row.numMedia, 10) }, (_, index) => ({
      url: `/api/messages/${row.id}/media/${index}?business=${encodeURIComponent(businessSlug)}`,
      contentType: row.media?.[index]?.contentType ?? "application/octet-stream",
    })),
    numSegments: row.numSegments,
  };
}

/** Advance only to the summary observed BEFORE fetching messages. An arrival
 * during the request remains unread; concurrent/older tabs cannot regress it. */
export async function markRead(userId: string, businessId: string, conversationId: string, observedAt?: Date | null) {
  const db = await getDb();
  if (observedAt === null) return;
  await db.execute(sql`
    INSERT INTO conversation_reads (user_id, conversation_id, last_read_at)
    SELECT ${userId}, c.id, ${observedAt ? sql`${observedAt.toISOString()}::timestamptz` : sql`c.last_message_at`}
    FROM conversations c
    LEFT JOIN conversation_reads r ON r.conversation_id = c.id AND r.user_id = ${userId}
    WHERE c.id = ${conversationId} AND c.business_id = ${businessId}
      AND c.last_message_at IS NOT NULL
      AND (r.last_read_at IS NULL OR r.last_read_at < ${observedAt ? sql`${observedAt.toISOString()}::timestamptz` : sql`c.last_message_at`})
    ON CONFLICT (user_id, conversation_id) DO UPDATE
      SET last_read_at = excluded.last_read_at
      WHERE conversation_reads.last_read_at < excluded.last_read_at
  `);
}

export function threadRevision(conversation: { messageRevision: string; updatedAt: Date }) {
  return `${conversation.messageRevision}:${conversation.updatedAt.toISOString()}`;
}

export async function updateDisplayName(businessId: string, conversationId: string, displayName: string | null) {
  const db = await getDb();
  const name = displayName?.trim() ? displayName.trim().slice(0, 80) : null;
  const updated = await db
    .update(conversations)
    .set({ displayName: name, updatedAt: new Date() })
    .where(and(eq(conversations.id, conversationId), eq(conversations.businessId, businessId)))
    .returning({ id: conversations.id });
  if (!updated[0]) {
    throw Object.assign(new Error("Conversation not found."), { status: 404, code: "NOT_FOUND" });
  }
  return name;
}

export { previewText, ilike, or }; // search helpers for future full-text use
