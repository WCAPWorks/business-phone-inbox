import { DETAILING_BUSINESS_ID } from "@/lib/business/ids";
import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { auditEvents, conversationReads, conversations, messages, rateLimitEvents, sendRequests } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import {
  clearConversation,
  deleteConversation,
  deleteConversations,
  deleteMessage,
  deleteMessages,
} from "@/lib/messages/deletes";

let phoneCounter = 0;
function uniquePhone() {
  phoneCounter += 1;
  return `+1500555${String(1000 + (phoneCounter % 9000))}`;
}

async function seedConversation(summary?: { preview: string; direction: string; at: Date }) {
  const db = await getDb();
  const id = newId();
  const now = new Date();
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID,
    id,
    remotePhoneE164: uniquePhone(),
    displayName: "Sam",
    lastMessagePreview: summary?.preview ?? null,
    lastMessageDirection: summary?.direction ?? null,
    lastMessageAt: summary?.at ?? null,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

async function seedMessage(
  conversationId: string,
  body: string,
  direction: "inbound" | "outbound",
  createdAt: Date,
) {
  const db = await getDb();
  const id = newId();
  await db.insert(messages).values({ businessId: DETAILING_BUSINESS_ID,
    id,
    conversationId,
    direction,
    body,
    providerStatus: direction === "inbound" ? "received" : "sent",
    numMedia: 0,
    createdAt,
  });
  return id;
}

async function conversationRow(id: string) {
  const db = await getDb();
  const [row] = await db.select().from(conversations).where(eq(conversations.id, id)).limit(1);
  return row ?? null;
}

async function messageCount(conversationId: string) {
  const db = await getDb();
  const rows = await db.select({ id: messages.id }).from(messages).where(eq(messages.conversationId, conversationId));
  return rows.length;
}

describe("message deletes", () => {
  it("deletes one message and refreshes the inbox preview to the previous message", async () => {
    const base = Date.now();
    const t1 = new Date(base);
    const t2 = new Date(base + 1000);
    const t3 = new Date(base + 2000);
    const conversationId = await seedConversation({ preview: "Third", direction: "inbound", at: t3 });
    await seedMessage(conversationId, "First", "inbound", t1);
    await seedMessage(conversationId, "Second", "outbound", t2);
    const m3 = await seedMessage(conversationId, "Third", "inbound", t3);

    const result = await deleteMessage({ businessId: DETAILING_BUSINESS_ID, conversationId, messageId: m3, userId: "user-a" });
    expect(result.deletedId).toBe(m3);
    expect(await messageCount(conversationId)).toBe(2);

    const row = await conversationRow(conversationId);
    expect(row?.lastMessagePreview).toBe("Second");
    expect(row?.lastMessageDirection).toBe("outbound");
    expect(row?.lastMessageAt?.toISOString()).toBe(t2.toISOString());

    const db = await getDb();
    const audits = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "message.delete"), eq(auditEvents.targetId, m3)));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.userId).toBe("user-a");
  });

  it("keeps the latest preview when deleting an older message", async () => {
    const base = Date.now();
    const conversationId = await seedConversation();
    const m1 = await seedMessage(conversationId, "Old", "inbound", new Date(base));
    await seedMessage(conversationId, "New", "inbound", new Date(base + 1000));

    await deleteMessage({ businessId: DETAILING_BUSINESS_ID, conversationId, messageId: m1, userId: "user-a" });
    const row = await conversationRow(conversationId);
    expect(row?.lastMessagePreview).toBe("New");
    expect(await messageCount(conversationId)).toBe(1);
  });

  it("leaves an empty conversation behind when the last message is deleted", async () => {
    const conversationId = await seedConversation();
    const m1 = await seedMessage(conversationId, "Only", "inbound", new Date());

    await deleteMessage({ businessId: DETAILING_BUSINESS_ID, conversationId, messageId: m1, userId: "user-a" });
    const row = await conversationRow(conversationId);
    expect(row).not.toBeNull();
    expect(row?.lastMessagePreview).toBeNull();
    expect(row?.lastMessageDirection).toBeNull();
    expect(row?.lastMessageAt).toBeNull();
  });

  it("404s for a missing message, a wrong conversation, or a missing conversation", async () => {
    const conversationId = await seedConversation();
    const otherId = await seedConversation();
    const m1 = await seedMessage(conversationId, "Hi", "inbound", new Date());

    await expect(deleteMessage({ businessId: DETAILING_BUSINESS_ID, conversationId, messageId: newId(), userId: "user-a" })).rejects.toMatchObject({
      status: 404,
    });
    await expect(deleteMessage({ businessId: DETAILING_BUSINESS_ID, conversationId: otherId, messageId: m1, userId: "user-a" })).rejects.toMatchObject({
      status: 404,
    });
    await expect(deleteMessage({ businessId: DETAILING_BUSINESS_ID, conversationId: newId(), messageId: m1, userId: "user-a" })).rejects.toMatchObject({
      status: 404,
    });
    expect(await messageCount(conversationId)).toBe(1);
  });

  it("bulk-deletes messages and reports missing ids", async () => {
    const base = Date.now();
    const conversationId = await seedConversation();
    const m1 = await seedMessage(conversationId, "One", "inbound", new Date(base));
    const m2 = await seedMessage(conversationId, "Two", "inbound", new Date(base + 1000));
    await seedMessage(conversationId, "Three", "inbound", new Date(base + 2000));
    const missing = newId();

    const result = await deleteMessages({ businessId: DETAILING_BUSINESS_ID, conversationId, messageIds: [m1, m2, missing, m1], userId: "user-a" });
    expect(result.deletedIds).toEqual([m1, m2]);
    expect(result.missingIds).toEqual([missing]);
    expect(await messageCount(conversationId)).toBe(1);

    const db = await getDb();
    const audits = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "message.delete_bulk"), eq(auditEvents.targetId, conversationId)));
    expect(audits).toHaveLength(1);
  });

  it("clears a conversation but keeps the contact", async () => {
    const conversationId = await seedConversation();
    await seedMessage(conversationId, "One", "inbound", new Date());
    await seedMessage(conversationId, "Two", "outbound", new Date(Date.now() + 1000));

    const result = await clearConversation({ businessId: DETAILING_BUSINESS_ID, conversationId, userId: "user-a" });
    expect(result).toEqual({ cleared: true, deletedCount: 2 });
    expect(await messageCount(conversationId)).toBe(0);
    const row = await conversationRow(conversationId);
    expect(row).not.toBeNull();
    expect(row?.lastMessagePreview).toBeNull();
  });

  it("deletes a conversation with all of its children", async () => {
    const db = await getDb();
    const conversationId = await seedConversation();
    await seedMessage(conversationId, "Hi", "inbound", new Date());
    const now = new Date();
    await db.insert(sendRequests).values({ businessId: DETAILING_BUSINESS_ID,
      id: newId(),
      clientRequestId: crypto.randomUUID(),
      userId: "user-a",
      conversationId,
      destinationE164: "+15005550000",
      body: "Hi",
      bodyHash: "hash",
      state: "accepted",
      createdAt: now,
      updatedAt: now,
    });
    await db.insert(conversationReads).values({ userId: "user-a", conversationId, lastReadAt: now });
    await db.insert(rateLimitEvents).values({ id: newId(), userId: "user-a", conversationId, kind: "send", createdAt: now });

    const result = await deleteConversation({ businessId: DETAILING_BUSINESS_ID, conversationId, userId: "user-a" });
    expect(result.deletedId).toBe(conversationId);
    expect(await conversationRow(conversationId)).toBeNull();
    expect(await messageCount(conversationId)).toBe(0);
    expect(await db.select().from(sendRequests).where(eq(sendRequests.conversationId, conversationId))).toHaveLength(0);
    expect(
      await db.select().from(conversationReads).where(eq(conversationReads.conversationId, conversationId)),
    ).toHaveLength(0);
    expect(
      await db.select().from(rateLimitEvents).where(eq(rateLimitEvents.conversationId, conversationId)),
    ).toHaveLength(0);

    const audits = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "conversation.delete"), eq(auditEvents.targetId, conversationId)));
    expect(audits).toHaveLength(1);
  });

  it("404s when deleting a missing conversation", async () => {
    await expect(deleteConversation({ businessId: DETAILING_BUSINESS_ID, conversationId: newId(), userId: "user-a" })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("bulk-deletes conversations and reports missing ids", async () => {
    const a = await seedConversation();
    const b = await seedConversation();
    await seedMessage(a, "A", "inbound", new Date());
    await seedMessage(b, "B", "inbound", new Date());
    const missing = newId();

    const result = await deleteConversations({ businessId: DETAILING_BUSINESS_ID, ids: [a, b, missing], userId: "user-a" });
    expect(result.deletedIds).toEqual([a, b]);
    expect(result.missingIds).toEqual([missing]);
    expect(await conversationRow(a)).toBeNull();
    expect(await conversationRow(b)).toBeNull();
    expect(await messageCount(a)).toBe(0);
    expect(await messageCount(b)).toBe(0);
  });
});
