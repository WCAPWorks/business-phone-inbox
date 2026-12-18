import { DETAILING_BUSINESS_ID, DETAILING_SLUG } from "@/lib/business/ids";
import { beforeEach, describe, expect, it } from "vitest";
import { conversations } from "@/db/schema";
import { newId } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { startOutboundConversation } from "@/lib/messages/new-outbound";
import { sendOutboundSms } from "@/lib/messages/send";
import { mockSmsProvider } from "@/lib/twilio/mock-provider";
import { setSmsProviderForTests } from "@/lib/twilio/provider";

const user = { id: "user-alex", email: "alex@example.test", name: "Alex" };

async function seedConversation() {
  const db = await getDb();
  const id = newId();
  const now = new Date();
  const suffix = id.replace(/\D/g, "").slice(-7).padStart(7, "0");
  await db.insert(conversations).values({ businessId: DETAILING_BUSINESS_ID,
    id,
    remotePhoneE164: `+1902${suffix}`,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

describe("outbound send", () => {
  beforeEach(() => {
    mockSmsProvider.reset();
    setSmsProviderForTests(mockSmsProvider);
    process.env.TWILIO_LIVE_SEND_ENABLED = "false";
    process.env.ALLOW_MOCK_SEND = "true";
    resetEnvCache();
  });

  it("sends once for a new clientRequestId", async () => {
    const conversationId = await seedConversation();
    const result = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG,
      user,
      conversationId,
      body: "Thanks for calling us.",
      clientRequestId: crypto.randomUUID(),
    });
    expect(result.ok).toBe(true);
    expect(mockSmsProvider.send).toBeDefined();
    expect(mockSmsProvider.sends).toHaveLength(1);
  });

  it("replays the same clientRequestId without a second provider call", async () => {
    const conversationId = await seedConversation();
    const clientRequestId = crypto.randomUUID();
    const first = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, user, conversationId, body: "One", clientRequestId });
    const second = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, user, conversationId, body: "One", clientRequestId });
    expect(first.ok && second.ok).toBe(true);
    expect(mockSmsProvider.sends).toHaveLength(1);
    if (second.ok) expect(second.replayed).toBe(true);
  });

  it("concurrent identical ids result in one provider call", async () => {
    const conversationId = await seedConversation();
    const clientRequestId = crypto.randomUUID();
    const results = await Promise.all([
      sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, user, conversationId, body: "Race", clientRequestId }),
      sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, user, conversationId, body: "Race", clientRequestId }),
    ]);
    expect(results.every((item) => item.ok || item.code === "UNKNOWN_OUTCOME" || item.code === "RATE_LIMIT" || item.ok)).toBe(true);
    expect(mockSmsProvider.sends).toHaveLength(1);
  });

  it("rejects empty and oversized bodies", async () => {
    const conversationId = await seedConversation();
    const empty = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, user, conversationId, body: "   ", clientRequestId: crypto.randomUUID() });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe("EMPTY_BODY");
    const huge = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG,
      user,
      conversationId,
      body: "a".repeat(153 * 5),
      clientRequestId: crypto.randomUUID(),
    });
    expect(huge.ok).toBe(false);
    if (!huge.ok) expect(huge.code).toBe("TOO_MANY_SEGMENTS");
    expect(mockSmsProvider.sends).toHaveLength(0);
  });

  it("creates a new outbound conversation when allowed", async () => {
    process.env.ALLOW_NEW_OUTBOUND = "true";
    resetEnvCache();
    const suffix = String(1000 + Math.floor(Math.random() * 100)).padStart(4, "0");
    const conversation = await startOutboundConversation(DETAILING_BUSINESS_ID, `+1902555${suffix}`);
    expect(conversation.remotePhoneE164).toBe(`+1902555${suffix}`);
    process.env.ALLOW_NEW_OUTBOUND = "false";
    resetEnvCache();
  });

  it("does not invoke the live adapter when the kill switch is false and mock is disallowed", async () => {
    process.env.ALLOW_MOCK_SEND = "false";
    resetEnvCache();
    const conversationId = await seedConversation();
    const productionLike = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG,
      user,
      conversationId,
      body: "Should not send",
      clientRequestId: crypto.randomUUID(),
    });
    expect(productionLike.ok).toBe(false);
    if (!productionLike.ok) expect(productionLike.code).toBe("LIVE_SEND_DISABLED");
    expect(mockSmsProvider.sends).toHaveLength(0);
    process.env.ALLOW_MOCK_SEND = "true";
    resetEnvCache();
  });

  it("marks known 4xx as failed", async () => {
    const conversationId = await seedConversation();
    mockSmsProvider.nextResult = {
      kind: "rejected",
      errorCode: "21610",
      errorMessage: "Unsubscribed",
      httpStatus: 400,
    };
    const result = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG,
      user,
      conversationId,
      body: "Hi",
      clientRequestId: crypto.randomUUID(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.state).toBe("failed");
  });

  it("marks ambiguous timeout as unknown and does not retry automatically", async () => {
    const conversationId = await seedConversation();
    mockSmsProvider.nextResult = { kind: "ambiguous", errorMessage: "timeout" };
    const clientRequestId = crypto.randomUUID();
    const first = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, user, conversationId, body: "Hi", clientRequestId });
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.code).toBe("UNKNOWN_OUTCOME");
    const second = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, user, conversationId, body: "Hi", clientRequestId });
    expect(mockSmsProvider.sends).toHaveLength(0);
    if (second.ok) expect(second.replayed).toBe(true);
    else expect(second.state).toBe("unknown");
  });

  it("requires a new clientRequestId for a manual retry", async () => {
    const conversationId = await seedConversation();
    mockSmsProvider.nextResult = { kind: "rejected", errorCode: "30007", errorMessage: "filtered", httpStatus: 400 };
    await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, user, conversationId, body: "Hi", clientRequestId: crypto.randomUUID() });
    mockSmsProvider.nextResult = null;
    const retry = await sendOutboundSms({ businessId: DETAILING_BUSINESS_ID, businessSlug: DETAILING_SLUG, user, conversationId, body: "Hi", clientRequestId: crypto.randomUUID() });
    expect(retry.ok).toBe(true);
    expect(mockSmsProvider.sends).toHaveLength(1);
  });
});
