import { DETAILING_BUSINESS_ID, DETAILING_SLUG } from "@/lib/business/ids";
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { conversations, messages } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { DELETE as deleteConversationRoute } from "@/app/api/conversations/[id]/route";
import { DELETE as deleteConversationsRoute } from "@/app/api/conversations/route";
import { DELETE as deleteMessagesRoute } from "@/app/api/conversations/[id]/messages/route";
import { DELETE as deleteMessageRoute } from "@/app/api/conversations/[id]/messages/[messageId]/route";

vi.mock("@/lib/auth/session", () => ({
  requireAllowlistedUser: vi.fn(async () => ({ id: "user-a", email: "alex@example.test", name: "Alex" })),
}));

const ORIGIN = "http://127.0.0.1:3000";
let phoneCounter = 0;

function authedDelete(url: string, body?: unknown) {
  const target = new URL(url);
  if (!target.searchParams.has("business")) target.searchParams.set("business", DETAILING_SLUG);
  return new Request(target, {
    method: "DELETE",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function seedConversation() {
  const db = await getDb();
  const id = newId();
  const now = new Date();
  phoneCounter += 1;
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID,
    id,
    remotePhoneE164: `+1703555${String(3000 + (phoneCounter % 6000))}`,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

async function seedMessage(conversationId: string, body = "Hi") {
  const db = await getDb();
  const id = newId();
  await db.insert(messages).values({ businessId: DETAILING_BUSINESS_ID,
    id,
    conversationId,
    direction: "inbound",
    body,
    providerStatus: "received",
    numMedia: 0,
    createdAt: new Date(),
  });
  return id;
}

describe("delete routes", () => {
  it("DELETE /api/conversations/[id] removes the conversation", async () => {
    const id = await seedConversation();
    await seedMessage(id);
    const response = await deleteConversationRoute(authedDelete(`${ORIGIN}/api/conversations/${id}`), {
      params: Promise.resolve({ id }),
    });
    expect(response.status).toBe(200);
    const db = await getDb();
    expect(await db.select().from(conversations).where(eq(conversations.id, id))).toHaveLength(0);
    expect(await db.select().from(messages).where(eq(messages.conversationId, id))).toHaveLength(0);
  });

  it("DELETE /api/conversations/[id] 404s for unknown or invalid ids", async () => {
    const missing = newId();
    const gone = await deleteConversationRoute(authedDelete(`${ORIGIN}/api/conversations/${missing}`), {
      params: Promise.resolve({ id: missing }),
    });
    expect(gone.status).toBe(404);
    const invalid = await deleteConversationRoute(authedDelete(`${ORIGIN}/api/conversations/not-a-uuid`), {
      params: Promise.resolve({ id: "not-a-uuid" }),
    });
    expect(invalid.status).toBe(404);
  });

  it("DELETE .../messages/[messageId] removes one message", async () => {
    const id = await seedConversation();
    const messageId = await seedMessage(id);
    const response = await deleteMessageRoute(
      authedDelete(`${ORIGIN}/api/conversations/${id}/messages/${messageId}`),
      { params: Promise.resolve({ id, messageId }) },
    );
    expect(response.status).toBe(200);
    const db = await getDb();
    expect(await db.select().from(messages).where(eq(messages.id, messageId))).toHaveLength(0);
    // The conversation itself survives a single-message delete.
    expect(await db.select().from(conversations).where(eq(conversations.id, id))).toHaveLength(1);
  });

  it("DELETE .../messages/[messageId] 404s when the message is elsewhere", async () => {
    const a = await seedConversation();
    const b = await seedConversation();
    const messageId = await seedMessage(a);
    const response = await deleteMessageRoute(authedDelete(`${ORIGIN}/api/conversations/${b}/messages/${messageId}`), {
      params: Promise.resolve({ id: b, messageId }),
    });
    expect(response.status).toBe(404);
  });

  it("DELETE .../messages bulk-deletes and clears", async () => {
    const id = await seedConversation();
    const m1 = await seedMessage(id, "One");
    const m2 = await seedMessage(id, "Two");
    const bulk = await deleteMessagesRoute(
      authedDelete(`${ORIGIN}/api/conversations/${id}/messages`, { messageIds: [m1, newId()] }),
      { params: Promise.resolve({ id }) },
    );
    expect(bulk.status).toBe(200);
    expect(await bulk.json()).toEqual({ deletedIds: [m1], missingIds: expect.any(Array) });

    const cleared = await deleteMessagesRoute(
      authedDelete(`${ORIGIN}/api/conversations/${id}/messages`, { clear: true }),
      { params: Promise.resolve({ id }) },
    );
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toEqual({ cleared: true, deletedCount: 1 });
    expect(m2).toBeTruthy();
  });

  it("DELETE .../messages rejects invalid bodies", async () => {
    const id = await seedConversation();
    const empty = await deleteMessagesRoute(authedDelete(`${ORIGIN}/api/conversations/${id}/messages`, {}), {
      params: Promise.resolve({ id }),
    });
    expect(empty.status).toBe(400);
    const badUuid = await deleteMessagesRoute(
      authedDelete(`${ORIGIN}/api/conversations/${id}/messages`, { messageIds: ["nope"] }),
      { params: Promise.resolve({ id }) },
    );
    expect(badUuid.status).toBe(400);
  });

  it("DELETE /api/conversations bulk-deletes conversations", async () => {
    const a = await seedConversation();
    const b = await seedConversation();
    const missing = newId();
    const response = await deleteConversationsRoute(
      authedDelete(`${ORIGIN}/api/conversations`, { ids: [a, b, missing] }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deletedIds: [a, b], missingIds: [missing] });
    const db = await getDb();
    expect(await db.select().from(conversations).where(eq(conversations.id, a))).toHaveLength(0);
  });

  it("DELETE /api/conversations rejects invalid bodies", async () => {
    const response = await deleteConversationsRoute(authedDelete(`${ORIGIN}/api/conversations`, { ids: [] }));
    expect(response.status).toBe(400);
  });
});
