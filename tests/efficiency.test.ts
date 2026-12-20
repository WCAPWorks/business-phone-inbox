import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { businesses, businessMembershipInvites, businessMemberships, conversations, conversationReads, messages, sendRequests, userWorkspacePreferences } from "@/db/schema";
import { getDb } from "@/lib/db";
import { newId } from "@/lib/crypto";
import { inboxPage, listInbox, unreadConversationCount, markRead, getThreadState, threadRevision } from "@/lib/messages/queries";
import { provisionUserAccess, rememberWorkspace, requireBusinessMembership } from "@/lib/business/access";
import { applyStatusCallback } from "@/lib/messages/status-callback";
import { assertSendRateLimit } from "@/lib/security/rate-limit";
import { resetEnvCache } from "@/lib/env";

const at = new Date("2026-11-08T12:00:00Z");
async function workspace() {
  const db = await getDb(); const id = newId();
  await db.insert(businesses).values({ id, name: "Synthetic efficiency", slug: `synthetic-${id}`, createdAt: at, updatedAt: at });
  return id;
}
async function contact(businessId: string, options: Partial<typeof conversations.$inferInsert> = {}) {
  const db = await getDb(); const id = newId();
  await db.insert(conversations).values({ id, businessId, remotePhoneE164: `+1902${String(Math.floor(Math.random() * 9000000) + 1000000)}`, createdAt: at, updatedAt: at, lastMessageAt: at, ...options });
  return id;
}

describe("database efficiency without semantic changes", () => {
  it("keeps unread per operator, counts outbound activity, and excludes empty threads", async () => {
    const businessId = await workspace();
    const id = await contact(businessId, { lastMessageDirection: "outbound" });
    await contact(businessId, { lastMessageAt: null });
    const other = await workspace(); await contact(other);
    expect(await unreadConversationCount("alice", businessId)).toBe(1);
    await markRead("alice", businessId, id, at);
    expect(await unreadConversationCount("alice", businessId)).toBe(0);
    expect(await unreadConversationCount("bob", businessId)).toBe(1);
    expect(await listInbox({ businessId, userId: "alice", unreadOnly: true })).toHaveLength(0);
  });

  it("pages all rows with timestamp ties and nulls, and counts beyond the first page", async () => {
    const businessId = await workspace(); const db = await getDb();
    const ids: string[] = [];
    for (let i = 0; i < 113; i++) ids.push(await contact(businessId, { remotePhoneE164: `+1800555${String(i).padStart(4,"0")}`, lastMessageAt: i < 6 ? null : at }));
    const first = await inboxPage({ businessId, userId: "page-user" });
    expect(first.items).toHaveLength(100); expect(first.nextCursor).not.toBeNull();
    expect(first.items.slice(0, 6).every((item) => item.lastMessageAt === null)).toBe(true);
    const second = await inboxPage({ businessId, userId: "page-user", cursor: first.nextCursor });
    expect(second.items).toHaveLength(13); expect(second.nextCursor).toBeNull();
    expect(new Set([...first.items, ...second.items].map((item) => item.id))).toEqual(new Set(ids));
    expect(await unreadConversationCount("page-user", businessId)).toBe(107);
    expect((await db.select().from(conversations).where(eq(conversations.businessId, businessId))).length).toBe(113);
  });

  it("preserves literal substring and whitespace-stripped phone searches in SQL", async () => {
    const businessId = await workspace();
    await contact(businessId, { displayName: "Ada 100%_\\ Service", remotePhoneE164: "+19025550123" });
    await contact(businessId, { displayName: "Unrelated", remotePhoneE164: "+19025550124" });
    for (const query of ["ADA", "100%_\\", "902 555 0123", "Service +1902"]) {
      const items = await listInbox({ businessId, userId: "search", query });
      expect(items).toHaveLength(1); expect(items[0].phone).toBe("+19025550123");
    }
    expect(await listInbox({ businessId, userId: "search", query: "not present" })).toHaveLength(0);
  });

  it("does not rewrite read state on refresh or hide a concurrent arrival", async () => {
    const businessId = await workspace(); const id = await contact(businessId); const db = await getDb();
    await markRead("reader", businessId, id, at);
    const newer = new Date(at.getTime() + 1000);
    await db.update(conversations).set({ lastMessageAt: newer }).where(eq(conversations.id, id));
    await Promise.all([markRead("reader", businessId, id, at), markRead("reader", businessId, id, at)]);
    expect(await unreadConversationCount("reader", businessId)).toBe(1);
    await markRead("reader", businessId, id, newer);
    await markRead("reader", businessId, id, at);
    const [read] = await db.select().from(conversationReads).where(and(eq(conversationReads.conversationId, id), eq(conversationReads.userId, "reader")));
    expect(read.lastReadAt).toEqual(newer);
    await markRead("outsider", await workspace(), id, newer);
    expect(await db.select().from(conversationReads).where(eq(conversationReads.userId, "outsider"))).toHaveLength(0);
  });

  it("revisions include status updates, equal-timestamp arrivals and deletes", async () => {
    const businessId = await workspace(); const id = await contact(businessId); const db = await getDb();
    const before = threadRevision((await getThreadState(businessId, id, "r"))!);
    const messageId = newId();
    await db.insert(messages).values({ id: messageId, businessId, conversationId: id, body: "fixture", direction: "outbound", providerStatus: "queued", createdAt: at });
    const inserted = threadRevision((await getThreadState(businessId, id, "r"))!);
    await db.update(messages).set({ providerStatus: "sent" }).where(eq(messages.id, messageId));
    const updated = threadRevision((await getThreadState(businessId, id, "r"))!);
    await db.delete(messages).where(eq(messages.id, messageId));
    const deleted = threadRevision((await getThreadState(businessId, id, "r"))!);
    expect(new Set([before, inserted, updated, deleted]).size).toBe(4);
  });

  it("never reprovisions a claimed invite after revocation, but claims new invites promptly", async () => {
    const businessId = await workspace(); const db = await getDb(); const user = { id: newId(), email: `${newId()}@example.test`, emailVerified: true };
    await db.insert(businessMembershipInvites).values({ id: newId(), businessId, email: user.email, role: "sales", createdAt: at });
    await provisionUserAccess(user);
    expect((await requireBusinessMembership({ userId: user.id, businessId })).membership.role).toBe("sales");
    await db.update(businessMemberships).set({ status: "revoked" }).where(eq(businessMemberships.userId, user.id));
    await provisionUserAccess(user);
    await expect(requireBusinessMembership({ userId: user.id, businessId })).rejects.toMatchObject({ status: 403 });
    await db.delete(businessMemberships).where(eq(businessMemberships.userId, user.id));
    await provisionUserAccess(user);
    await expect(requireBusinessMembership({ userId: user.id, businessId })).rejects.toMatchObject({ status: 403 });
    const second = await workspace();
    await db.insert(businessMembershipInvites).values({ id: newId(), businessId: second, email: user.email, role: "member", createdAt: at });
    await provisionUserAccess(user);
    await expect(requireBusinessMembership({ userId: user.id, businessId: second })).resolves.toBeTruthy();
  });

  it("only writes the workspace preference when the workspace changes", async () => {
    const businessId = await workspace(); const other = await workspace(); const db = await getDb(); const userId = newId();
    await rememberWorkspace(userId, businessId);
    const read = async () => (await db.select().from(userWorkspacePreferences).where(eq(userWorkspacePreferences.userId, userId)))[0];
    const first = await read(); await rememberWorkspace(userId, businessId); expect(await read()).toEqual(first);
    await rememberWorkspace(userId, other); expect((await read()).lastBusinessId).toBe(other);
  });

  it("concurrent callbacks converge without regressing a terminal message or send ledger", async () => {
    const businessId = await workspace(); const id = await contact(businessId); const db = await getDb(); const sid = `SM${newId()}`;
    await db.insert(messages).values({ id: newId(), businessId, conversationId: id, body: "fixture", direction: "outbound", twilioSid: sid, providerStatus: "queued", createdAt: at });
    await Promise.all(["sent", "delivered", "queued", "sending"].map((status) => applyStatusCallback({ MessageSid: sid, MessageStatus: status })));
    const [message] = await db.select().from(messages).where(eq(messages.twilioSid, sid));
    expect(message.providerStatus).toBe("delivered");
    await db.insert(sendRequests).values({ id: newId(), businessId, conversationId: id, userId: "r", clientRequestId: newId(), destinationE164: "+19025550123", body: "fixture", bodyHash: "hash", state: "sending", twilioSid: sid, createdAt: at, updatedAt: at });
    await applyStatusCallback({ MessageSid: sid, MessageStatus: "delivered" });
    expect((await db.select().from(sendRequests).where(eq(sendRequests.twilioSid, sid)))[0].state).toBe("delivered");
  });

  it("atomically admits only the allowed number of competing reservations", async () => {
    const businessId = await workspace(); const id = await contact(businessId); const userId = newId();
    const original = process.env.SMS_RATE_LIMIT_PER_USER_PER_MINUTE;
    process.env.SMS_RATE_LIMIT_PER_USER_PER_MINUTE = "2"; resetEnvCache();
    try {
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => assertSendRateLimit(userId, id)));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(6);
    } finally { process.env.SMS_RATE_LIMIT_PER_USER_PER_MINUTE = original; resetEnvCache(); }
  });
});
